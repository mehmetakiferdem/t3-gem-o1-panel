# Cross-compile for the board:
#   source ~/T3Gemstone/examples/build/ubuntu-jammy/env && make
# CC/CFLAGS come from the T3 toolchain env (aarch64, sysroot).

CC ?= gcc
CFLAGS ?= -O2 -g
CFLAGS += -std=gnu11 -Wall -Wextra -Wshadow -Wformat=2 -Wno-unused-parameter
LDLIBS += -lm

OUT := ../build/gemstone-sensord
SRCS := sensord.c lps22df.c icm20948.c ahrs.c mag_cal.c

all: $(OUT)

$(OUT): $(SRCS) $(wildcard *.h)
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) $(SRCS) -o $@ $(LDFLAGS) $(LDLIBS)

clean:
	rm -f $(OUT)

.PHONY: all clean
