// SPDX-License-Identifier: Apache-2.0
//
// gemstone-sensord: reads the T3 Gemstone O1 onboard IMU (ICM-20948 + AK09916)
// and barometer (LPS22DF) and prints one JSON object per line on stdout.
//
//   {"type":"status","stage":"...","msg":"..."}      lifecycle / errors
//   {"type":"data","t":12.34,"imu":{...},"baro":{...}}  samples ("imu"/"baro" may be null)
//
// The IMU is fused at 100 Hz with the Mahony filter from the T3 examples
// (ahrs.c); samples are emitted at --rate Hz (default 10).

#include "ahrs.h"
#include "icm20948.h"
#include "lps22df.h"
#include "mag_cal.h"

#include <errno.h>
#include <math.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define LOOP_HZ 100
#define LOOP_PERIOD_NS (1000000000L / LOOP_HZ)
#define NSEC_PER_SEC 1000000000L
#define GYRO_CAL_SAMPLES 500
#define GYRO_CAL_INTERVAL_US 10000
#define DEG_TO_RAD 0.01745329252f
#define BARO_SPEED_HZ 1000000u

static volatile sig_atomic_t g_running = 1;

static void on_signal(int sig)
{
    (void)sig;
    g_running = 0;
}

typedef struct
{
    const char* imu_path;
    const char* baro_path;
    const char* mag_cal_path;
    int rate_hz;
    bool use_mag;
} options_t;

static void usage(const char* prog)
{
    fprintf(stderr,
            "Usage: %s [--imu PATH] [--baro PATH] [--rate HZ] [--mag-cal FILE] [--no-mag]\n"
            "  --imu PATH      ICM-20948 spidev (default /dev/spidev0.3)\n"
            "  --baro PATH     LPS22DF spidev (default /dev/spidev0.1)\n"
            "  --rate HZ       output rate, 1..50 (default 10)\n"
            "  --mag-cal FILE  magnetometer calibration written by the imu example\n"
            "  --no-mag        do not use the magnetometer\n",
            prog);
}

static int parse_options(int argc, char** argv, options_t* o)
{
    o->imu_path = "/dev/spidev0.3";
    o->baro_path = "/dev/spidev0.1";
    o->mag_cal_path = NULL;
    o->rate_hz = 10;
    o->use_mag = true;

    for (int i = 1; i < argc; i++)
    {
        const char* a = argv[i];
        bool has_value = i + 1 < argc;
        if (strcmp(a, "--imu") == 0 && has_value)
            o->imu_path = argv[++i];
        else if (strcmp(a, "--baro") == 0 && has_value)
            o->baro_path = argv[++i];
        else if (strcmp(a, "--mag-cal") == 0 && has_value)
            o->mag_cal_path = argv[++i];
        else if (strcmp(a, "--rate") == 0 && has_value)
            o->rate_hz = atoi(argv[++i]);
        else if (strcmp(a, "--no-mag") == 0)
            o->use_mag = false;
        else
        {
            usage(argv[0]);
            return -1;
        }
    }
    if (o->rate_hz < 1 || o->rate_hz > 50)
    {
        usage(argv[0]);
        return -1;
    }
    return 0;
}

/* Prints a JSON string literal; only plain ASCII messages are passed in here. */
static void json_str(const char* s)
{
    putchar('"');
    for (; *s; s++)
    {
        if (*s == '"' || *s == '\\')
            putchar('\\');
        if ((unsigned char)*s >= 0x20)
            putchar(*s);
    }
    putchar('"');
}

static void status(const char* stage, const char* msg)
{
    printf("{\"type\":\"status\",\"stage\":");
    json_str(stage);
    printf(",\"msg\":");
    json_str(msg);
    printf("}\n");
}

/* JSON has no NaN/Inf: emit null for anything non-finite. */
static void num(const char* key, double v, int prec, bool comma)
{
    if (isfinite(v))
        printf("\"%s\":%.*f", key, prec, v);
    else
        printf("\"%s\":null", key);
    if (comma)
        putchar(',');
}

static double mono_s(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

static void timespec_add_ns(struct timespec* ts, long nsec)
{
    ts->tv_nsec += nsec;
    while (ts->tv_nsec >= NSEC_PER_SEC)
    {
        ts->tv_nsec -= NSEC_PER_SEC;
        ts->tv_sec++;
    }
}

int main(int argc, char** argv)
{
    options_t opts;
    if (parse_options(argc, argv, &opts) != 0)
        return EXIT_FAILURE;

    setvbuf(stdout, NULL, _IOLBF, 0);
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGPIPE, on_signal);

    char msg[256];

    /* --- barometer --- */
    lps22df_t baro = {.fd = -1};
    bool baro_ok = false;
    if (lps22df_open(&baro, opts.baro_path, BARO_SPEED_HZ) == 0 && lps22df_start(&baro) == 0)
    {
        baro_ok = true;
        status("baro", "LPS22DF ready");
    }
    else
    {
        snprintf(msg, sizeof(msg), "LPS22DF unavailable on %s: %s", opts.baro_path, strerror(errno));
        status("baro_error", msg);
    }

    /* --- IMU --- */
    icm20948_data_t data;
    memset(&data, 0, sizeof(data));
    char tag[] = "icm20948";
    icm20948_handle_t imu = icm20948_create(&data, tag);
    icm20948_config_t config;
    icm20948_config_default(&config);
    config.enable_mag = opts.use_mag;
    config.mag_required = false;

    bool imu_ok = false;
    bool mag_active = false;
    if (imu != NULL && icm20948_spi_bus_init(imu, opts.imu_path) == 0 && icm20948_configure(imu, &config) == 0)
    {
        imu_ok = true;
        mag_active = icm20948_mag_available(imu);
        status("imu", mag_active ? "ICM-20948 ready, magnetometer on" : "ICM-20948 ready, no magnetometer");
    }
    else
    {
        snprintf(msg, sizeof(msg), "ICM-20948 unavailable on %s", opts.imu_path);
        status("imu_error", msg);
    }

    /* With neither sensor up there is nothing to stream; the barometer retry
       below still runs, so keep going and let the dashboard show "no data". */
    if (!imu_ok && !baro_ok)
        status("degraded", "no sensor could be opened, retrying the barometer");

    mag_cal_t mag_cal;
    mag_cal_identity(&mag_cal);
    bool mag_calibrated = false;

    if (imu_ok)
    {
        /* The driver refuses to calibrate while the board moves; try a few times. */
        bool gyro_ok = false;
        for (int attempt = 1; attempt <= 3 && g_running && !gyro_ok; attempt++)
        {
            status("gyro_cal", "calibrating gyroscope, keep the board still");
            gyro_ok = icm20948_calibrate_gyro(imu, GYRO_CAL_SAMPLES, GYRO_CAL_INTERVAL_US) == 0;
        }
        if (gyro_ok)
            status("gyro_cal_done", "gyroscope calibrated");
        else
            status("gyro_cal_error", "board kept moving, running without gyro calibration");

        if (mag_active && opts.mag_cal_path != NULL)
        {
            if (mag_cal_load(&mag_cal, opts.mag_cal_path) == 0)
            {
                mag_calibrated = true;
                status("mag_cal", "magnetometer calibration loaded");
            }
            else
                status("mag_cal", "no magnetometer calibration, heading may be biased");
        }
    }

    ahrs_t ahrs;
    ahrs_init(&ahrs, AHRS_DEFAULT_KP, AHRS_DEFAULT_KI);

    const unsigned long emit_every = (unsigned long)(LOOP_HZ / opts.rate_hz);
    unsigned long iteration = 0;
    int imu_failures = 0;
    int baro_failures = 0;
    bool imu_sample_valid = false;

    struct timespec deadline;
    clock_gettime(CLOCK_MONOTONIC, &deadline);
    double prev = mono_s();

    status("running", "streaming");

    while (g_running)
    {
        if (imu_ok)
        {
            if (icm20948_get_agmt(imu) == 0)
            {
                imu_failures = 0;
                /* On the O1 the ICM-20948 faces the underside of the board (it reads -1 g
                   on Z when the board lies face up). Rotate 180 degrees about X so every
                   vector is in the board's own frame: Y and Z change sign. */
                data.ay = -data.ay;
                data.az = -data.az;
                data.gy = -data.gy;
                data.gz = -data.gz;
                data.my = -data.my;
                data.mz = -data.mz;
                const double now = mono_s();
                const float dt = (float)(now - prev);
                prev = now;

                float mag[3] = {0.0f, 0.0f, 0.0f};
                /* An uncalibrated magnetometer (hard-iron offset of the board, a laptop next
                   to it) gives a field direction that is simply wrong and makes the heading
                   spin; until a calibration is loaded the filter runs on gravity + gyro. */
                if (mag_active && mag_calibrated)
                {
                    const float raw[3] = {data.mx, data.my, data.mz};
                    mag_cal_apply(&mag_cal, raw, mag);
                }
                ahrs_update(&ahrs, data.gx * DEG_TO_RAD, data.gy * DEG_TO_RAD, data.gz * DEG_TO_RAD, data.ax, data.ay,
                            data.az, mag[0], mag[1], mag[2], dt);
                imu_sample_valid = true;
            }
            else if (++imu_failures >= 10)
            {
                imu_sample_valid = false;
                imu_failures = 0;
                if (icm20948_check_online(imu) != 0)
                {
                    status("imu_error", "IMU lost, reconfiguring");
                    if (icm20948_configure(imu, &config) == 0)
                        ahrs_init(&ahrs, AHRS_DEFAULT_KP, AHRS_DEFAULT_KI);
                }
            }
        }

        if (iteration % emit_every == 0)
        {
            printf("{\"type\":\"data\",");
            num("t", mono_s(), 3, true);

            printf("\"imu\":");
            if (imu_ok && imu_sample_valid)
            {
                float roll, pitch, yaw;
                ahrs_get_euler(&ahrs, &roll, &pitch, &yaw);
                const float heading = ahrs_get_heading(&ahrs, 0.0f);
                putchar('{');
                num("roll", roll, 2, true);
                num("pitch", pitch, 2, true);
                num("yaw", yaw, 2, true);
                num("heading", heading, 1, true);
                num("ax", data.ax, 4, true);
                num("ay", data.ay, 4, true);
                num("az", data.az, 4, true);
                num("gx", data.gx, 3, true);
                num("gy", data.gy, 3, true);
                num("gz", data.gz, 3, true);
                if (mag_active && data.mag_valid)
                {
                    num("mx", data.mx, 2, true);
                    num("my", data.my, 2, true);
                    num("mz", data.mz, 2, true);
                }
                num("temp", data.temp, 2, true);
                printf("\"mag\":%s,\"mag_cal\":%s}", mag_active ? "true" : "false", mag_calibrated ? "true" : "false");
            }
            else
                printf("null");

            printf(",\"baro\":");
            double hpa, btemp;
            if (baro_ok && lps22df_read(&baro, &hpa, &btemp) == 0 && hpa > 260.0 && hpa < 1260.0)
            {
                baro_failures = 0;
                putchar('{');
                num("pressure", hpa, 3, true);
                num("temp", btemp, 2, false);
                putchar('}');
            }
            else
            {
                printf("null");
                /* the first sample after start-up is legitimately empty; give up only after a few */
                if (baro_ok && ++baro_failures >= 5 * opts.rate_hz)
                {
                    baro_ok = false;
                    lps22df_close(&baro);
                }
            }

            printf("}\n");
        }

        /* barometer missing or lost: try to (re)open it every 5 s */
        if (!baro_ok && iteration % (5 * LOOP_HZ) == 0)
        {
            if (lps22df_open(&baro, opts.baro_path, BARO_SPEED_HZ) == 0 && lps22df_start(&baro) == 0)
            {
                baro_ok = true;
                baro_failures = 0;
                status("baro", "LPS22DF ready");
            }
        }

        iteration++;
        timespec_add_ns(&deadline, LOOP_PERIOD_NS);
        struct timespec now_ts;
        clock_gettime(CLOCK_MONOTONIC, &now_ts);
        /* If we fell far behind (e.g. suspended), resynchronise instead of bursting. */
        if (now_ts.tv_sec > deadline.tv_sec + 1)
            deadline = now_ts;
        clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &deadline, NULL);
    }

    status("stopped", "exiting");
    if (imu != NULL)
        icm20948_delete(imu);
    lps22df_close(&baro);
    return EXIT_SUCCESS;
}
