// SPDX-License-Identifier: Apache-2.0
// Debug helper: dumps LPS22DF registers. Not installed on the board.
#include "lps22df.h"

#include <fcntl.h>
#include <linux/spi/spidev.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>

static int rd(int fd, unsigned char reg, unsigned char* out, int n)
{
    unsigned char buf[16] = {0};
    buf[0] = 0x80 | reg;
    struct spi_ioc_transfer tr;
    memset(&tr, 0, sizeof(tr));
    tr.tx_buf = (unsigned long)buf;
    tr.rx_buf = (unsigned long)buf;
    tr.len = (unsigned)n + 1;
    tr.speed_hz = 1000000;
    tr.bits_per_word = 8;
    if (ioctl(fd, SPI_IOC_MESSAGE(1), &tr) < 0)
        return -1;
    memcpy(out, buf + 1, (size_t)n);
    return 0;
}

int main(int argc, char** argv)
{
    lps22df_t d = {.fd = -1};
    const char* path = argc > 1 ? argv[1] : "/dev/spidev0.1";
    if (lps22df_open(&d, path, 1000000) != 0)
    {
        perror("open");
        return 1;
    }
    lps22df_start(&d);
    for (int k = 0; k < 4; k++)
    {
        usleep(300000);
        unsigned char r[16];
        printf("pass %d:", k);
        for (unsigned char reg = 0x0F; reg <= 0x12; reg++)
        {
            rd(d.fd, reg, r, 1);
            printf(" [%02X]=%02X", reg, r[0]);
        }
        for (unsigned char reg = 0x27; reg <= 0x2C; reg++)
        {
            rd(d.fd, reg, r, 1);
            printf(" [%02X]=%02X", reg, r[0]);
        }
        rd(d.fd, 0x28, r, 5);
        printf(" | burst28: %02X %02X %02X %02X %02X", r[0], r[1], r[2], r[3], r[4]);
        double p, t;
        lps22df_read(&d, &p, &t);
        printf(" -> %.3f hPa %.2f C\n", p, t);
    }
    lps22df_close(&d);
    return 0;
}
