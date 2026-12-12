// SPDX-License-Identifier: Apache-2.0
//
// Minimal LPS22DF barometer driver over Linux spidev.

#ifndef LPS22DF_H
#define LPS22DF_H

#include <stdint.h>

#define LPS22DF_WHO_AM_I_VAL 0xB4

typedef struct
{
    int fd;
    uint32_t speed_hz;
} lps22df_t;

/* Opens the spidev node and checks WHO_AM_I. Returns 0 on success. */
int lps22df_open(lps22df_t* dev, const char* path, uint32_t speed_hz);

/* Continuous mode, 10 Hz output, 16-sample averaging, block data update. */
int lps22df_start(lps22df_t* dev);

/* Latest pressure (hPa) and sensor temperature (degC). Returns 0 on success. */
int lps22df_read(lps22df_t* dev, double* pressure_hpa, double* temp_c);

void lps22df_close(lps22df_t* dev);

#endif
