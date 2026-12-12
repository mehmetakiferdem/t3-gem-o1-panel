// SPDX-License-Identifier: Apache-2.0
//
// Minimal LPS22DF barometer driver over Linux spidev.
// Register map: ST LPS22DF datasheet (DS13734).

#include "lps22df.h"

#include <errno.h>
#include <fcntl.h>
#include <linux/spi/spidev.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

#define REG_WHO_AM_I 0x0F
#define REG_CTRL_REG1 0x10
#define REG_CTRL_REG2 0x11
#define REG_STATUS 0x27
#define REG_PRESS_OUT_XL 0x28

#define CTRL_REG1_ODR_10HZ (0x3 << 3)
#define CTRL_REG1_AVG_16 0x2
#define CTRL_REG2_IF_ADD_INC 0x10
#define CTRL_REG2_BDU 0x08

#define SPI_READ 0x80

static int xfer(lps22df_t* dev, uint8_t* buf, uint32_t len)
{
    struct spi_ioc_transfer tr;
    memset(&tr, 0, sizeof(tr));
    tr.tx_buf = (unsigned long)buf;
    tr.rx_buf = (unsigned long)buf;
    tr.len = len;
    tr.speed_hz = dev->speed_hz;
    tr.bits_per_word = 8;
    return ioctl(dev->fd, SPI_IOC_MESSAGE(1), &tr) < 0 ? -1 : 0;
}

static int read_regs(lps22df_t* dev, uint8_t reg, uint8_t* out, uint32_t n)
{
    uint8_t buf[8];
    if (n + 1 > sizeof(buf))
    {
        errno = EINVAL;
        return -1;
    }
    memset(buf, 0, sizeof(buf));
    buf[0] = SPI_READ | reg;
    if (xfer(dev, buf, n + 1) != 0)
    {
        return -1;
    }
    memcpy(out, buf + 1, n);
    return 0;
}

static int write_reg(lps22df_t* dev, uint8_t reg, uint8_t val)
{
    uint8_t buf[2] = {reg & 0x7F, val};
    return xfer(dev, buf, sizeof(buf));
}

int lps22df_open(lps22df_t* dev, const char* path, uint32_t speed_hz)
{
    dev->speed_hz = speed_hz;
    dev->fd = open(path, O_RDWR | O_CLOEXEC);
    if (dev->fd < 0)
    {
        return -1;
    }

    uint8_t mode = SPI_MODE_3;
    uint8_t bits = 8;
    if (ioctl(dev->fd, SPI_IOC_WR_MODE, &mode) < 0 || ioctl(dev->fd, SPI_IOC_WR_BITS_PER_WORD, &bits) < 0 ||
        ioctl(dev->fd, SPI_IOC_WR_MAX_SPEED_HZ, &speed_hz) < 0)
    {
        lps22df_close(dev);
        return -1;
    }

    /* The part powers up with I2C/I3C active; the first SPI frame after power-up
       can come back garbled, so give WHO_AM_I a few attempts. */
    for (int attempt = 0; attempt < 5; attempt++)
    {
        uint8_t id = 0;
        if (read_regs(dev, REG_WHO_AM_I, &id, 1) == 0 && id == LPS22DF_WHO_AM_I_VAL)
        {
            return 0;
        }
        usleep(10000);
    }
    lps22df_close(dev);
    errno = ENODEV;
    return -1;
}

int lps22df_start(lps22df_t* dev)
{
    if (write_reg(dev, REG_CTRL_REG2, CTRL_REG2_IF_ADD_INC | CTRL_REG2_BDU) != 0)
    {
        return -1;
    }
    return write_reg(dev, REG_CTRL_REG1, CTRL_REG1_ODR_10HZ | CTRL_REG1_AVG_16);
}

int lps22df_read(lps22df_t* dev, double* pressure_hpa, double* temp_c)
{
    uint8_t d[5];
    if (read_regs(dev, REG_PRESS_OUT_XL, d, sizeof(d)) != 0)
    {
        return -1;
    }

    /* 24-bit two's complement pressure, 4096 LSB/hPa; 16-bit temperature, 100 LSB/degC */
    int32_t p = (int32_t)((uint32_t)d[2] << 24 | (uint32_t)d[1] << 16 | (uint32_t)d[0] << 8) >> 8;
    int16_t t = (int16_t)((uint16_t)d[4] << 8 | d[3]);

    *pressure_hpa = p / 4096.0;
    *temp_c = t / 100.0;
    return 0;
}

void lps22df_close(lps22df_t* dev)
{
    if (dev->fd >= 0)
    {
        close(dev->fd);
    }
    dev->fd = -1;
}
