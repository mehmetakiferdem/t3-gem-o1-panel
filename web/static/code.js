// "Kodu göster" content: terminal commands and short source excerpts, per topic.
// Commands are safe to run on the board while the panel is running.
"use strict";

window.PANEL_CODE = {
  hareket: {
    intro: "Hareket sensörü (ICM-20948) kartın SPI hattına bağlı ve /dev/spidev0.3 üzerinden okunuyor. Panelin yardımcı programı ölçümleri saniyede 100 kez okuyup Mahony filtresiyle eğime ve yöne çeviriyor.",
    terminal: [
      { note: "Panelin o anki hareket ölçümlerini JSON olarak gör (kartta ya da bilgisayarında çalışır):",
        cmd: "curl -s http://192.168.7.2:8080/api/snapshot | python3 -c \"import json,sys; print(json.load(sys.stdin)['motion']['imu'])\"" },
      { note: "SPI aygıtlarını listele; hareket sensörü spidev0.3:",
        cmd: "ls -l /dev/spidev*" },
      { note: "T3'ün örnek programını kendi bilgisayarında kart için derle ve karta gönder (examples deposu):",
        cmd: "git clone https://github.com/t3gemstone/examples.git\ncd examples && ./setup.sh && devbox shell\nPROJECT=imu CROSS_COMPILE=true task build\nscp -r build/examples/imu gemstone@192.168.7.2:~/" },
    ],
    source: {
      lang: "C",
      file: "sensord.c (panelin yardımcı programı)",
      link: "https://github.com/t3gemstone/examples/tree/main/imu",
      linkText: "T3 örneği: examples/imu",
      code: `/* 100 Hz döngü: sensörü oku, eğim ve yönü hesapla */
if (icm20948_get_agmt(imu) == 0) {
    /* sensör kartın alt yüzüne bakıyor: Y ve Z işaret değiştirir */
    data.ay = -data.ay;  data.az = -data.az;
    data.gy = -data.gy;  data.gz = -data.gz;

    ahrs_update(&ahrs,
                data.gx * DEG_TO_RAD, data.gy * DEG_TO_RAD, data.gz * DEG_TO_RAD,
                data.ax, data.ay, data.az,      /* ivme, g        */
                mag[0], mag[1], mag[2],         /* manyetik alan  */
                dt);
}
ahrs_get_euler(&ahrs, &roll, &pitch, &yaw);   /* derece */`,
    },
  },

  sicaklik: {
    intro: "Sıcaklık ve nem sensörü (HDC2010) I2C hattına bağlı. Linux'un kendi sürücüsü onu yüklüyor; değerler dosya gibi okunabiliyor.",
    terminal: [
      { note: "Sensörün ham değerlerini oku:",
        cmd: "cd /sys/bus/iio/devices/iio:device0\ncat name in_temp_raw in_temp_scale in_temp_offset\ncat in_humidityrelative_raw in_humidityrelative_scale" },
      { note: "I2C hattındaki cihazları gör (sensör 0x41 adresinde, UU = sürücü kullanıyor):",
        cmd: "sudo i2cdetect -y 0" },
    ],
    source: {
      lang: "Python",
      file: "hdc2010.py (kartta python3 ile çalıştırılabilir)",
      code: `from pathlib import Path

d = Path("/sys/bus/iio/devices/iio:device0")
oku = lambda ad: float((d / ad).read_text())

sicaklik = (oku("in_temp_raw") + oku("in_temp_offset")) * oku("in_temp_scale") / 1000
nem = oku("in_humidityrelative_raw") * oku("in_humidityrelative_scale") / 1000

print(f"Sıcaklık: {sicaklik:.1f} °C   Nem: %{nem:.0f}")`,
    },
  },

  basinc: {
    intro: "Basınç sensörü (LPS22DF) SPI hattında, /dev/spidev0.1 üzerinde. Panel onu saniyede 10 kez okuyor.",
    terminal: [
      { note: "Yalnızca barometreyi oku (hareket sensörüne dokunmaz; Ctrl+C ile durdur):",
        cmd: "~/gemstone-panel/gemstone-sensord --imu /dev/null --rate 1" },
      { note: "Panelin son basınç ölçümü:",
        cmd: "curl -s http://192.168.7.2:8080/api/snapshot | python3 -c \"import json,sys; print(json.load(sys.stdin)['motion']['baro'])\"" },
    ],
    source: {
      lang: "C",
      file: "lps22df.c (panelin yardımcı programı)",
      code: `/* 0x28'den başlayarak 5 bayt oku: 3 bayt basınç, 2 bayt sıcaklık */
uint8_t d[5];
read_regs(dev, 0x28, d, sizeof(d));

int32_t p = (int32_t)(d[2] << 24 | d[1] << 16 | d[0] << 8) >> 8;  /* 24 bit işaretli */
int16_t t = (int16_t)(d[4] << 8 | d[3]);

*pressure_hpa = p / 4096.0;   /* 4096 birim = 1 hPa   */
*temp_c       = t / 100.0;    /* 100 birim  = 1 °C    */`,
    },
  },

  saglik: {
    intro: "Bu sayfadaki her şey Linux'un /proc ve /sys klasörlerinden okunuyor; özel bir program gerekmiyor.",
    terminal: [
      { note: "İşlemci sıcaklıkları (bin ile bölünce °C):",
        cmd: "cat /sys/class/thermal/thermal_zone*/temp" },
      { note: "Çalışan programlar ve meşguliyet (çıkmak için q):",
        cmd: "htop" },
      { note: "Bellek ve depolama:",
        cmd: "free -h\ndf -h /" },
      { note: "Panel servisinin durumu ve son kayıtları:",
        cmd: "systemctl status gemstone-panel\njournalctl -u gemstone-panel -n 30" },
    ],
    source: {
      lang: "Python",
      file: "panel.py (panelin sunucusu)",
      code: `def read_thermal():
    zones = []
    for z in sorted(Path("/sys/class/thermal").glob("thermal_zone*")):
        t = int((z / "temp").read_text()) / 1000      # milidereceden °C'ye
        zones.append({"name": (z / "type").read_text().strip(), "temp": t})
    return zones`,
    },
  },

  baglanti: {
    intro: "Kart USB kablosu üzerinden bilgisayara bir ağ kartı gibi görünür (USB gadget). Kartın adresi 192.168.7.2'dir.",
    terminal: [
      { note: "Bilgisayarından karta bağlan:",
        cmd: "ssh gemstone@192.168.7.2" },
      { note: "Kartın ağ arayüzleri ve adresleri:",
        cmd: "ip -br addr\nnmcli device status" },
      { note: "Kartı Wi-Fi ağına bağla (ağ adını ve şifreyi kendininkiyle değiştir):",
        cmd: "sudo nmcli device wifi connect \"AgAdi\" password \"Sifre\"" },
    ],
    source: {
      lang: "Python",
      file: "panel.py (panelin sunucusu)",
      code: `# ağ arayüzlerini ip komutunun JSON çıktısından oku
raw = subprocess.run(["ip", "-j", "addr"], capture_output=True, text=True).stdout
for itf in json.loads(raw):
    adresler = [a["local"] for a in itf["addr_info"] if a["family"] == "inet"]
    print(itf["ifname"], adresler)`,
    },
  },

  kamera: {
    intro: "Kameralar /dev/video aygıtı olarak görünür. Panel her aygıta Linux'un V4L2 arayüzüyle \"görüntü yakalayabiliyor musun?\" diye sorar; video kodlayıcılar gibi kamera olmayan aygıtları eler.",
    terminal: [
      { note: "Görüntü aygıtlarını ve adlarını listele:",
        cmd: "ls /dev/video*\ncat /sys/class/video4linux/video*/name" },
      { note: "USB'ye takılı cihazlar:",
        cmd: "lsusb" },
      { note: "Kamera ayrıntıları için v4l-utils kur (internet gerekir):",
        cmd: "sudo apt install v4l-utils\nv4l2-ctl --list-devices" },
    ],
    source: {
      lang: "Python",
      file: "panel.py (panelin sunucusu)",
      code: `# VIDIOC_QUERYCAP: aygıta ne yapabildiğini sor
buf = bytearray(104)
fcntl.ioctl(fd, 0x80685600, buf, True)
caps = struct.unpack_from("<I", buf, 88)[0]       # device_caps
yakalama = caps & (0x1 | 0x1000)                  # VIDEO_CAPTURE (tek/çok düzlem)
donusturucu = caps & (0x8000 | 0x4000)           # M2M: kodlayıcı, kamera değil
kamera_mi = bool(yakalama) and not donusturucu`,
    },
  },
  isiklar: {
    intro: "Linux, kartın ışıklarını /sys/class/leds klasöründe birer dosya olarak gösterir. Işığın brightness dosyasına 1 yazmak onu yakar, 0 yazmak söndürür. Bu dosyalar normalde yalnızca yöneticiye (root) açıktır; panelin kurulumu yalnızca kırmızı ve yeşil ışık için gpio grubuna izin verir.",
    terminal: [
      { note: "Karttaki ışıkları listele:", cmd: "ls /sys/class/leds" },
      { note: "Kırmızı ışığı yak, sonra söndür:", cmd: "echo 1 | sudo tee /sys/class/leds/RED/brightness\necho 0 | sudo tee /sys/class/leds/RED/brightness" },
      { note: "Yeşil ışığı çekirdeğe yanıp söndürt (timer tetikleyicisi), sonra eski haline döndür:", cmd: "echo timer | sudo tee /sys/class/leds/GREEN/trigger\necho none | sudo tee /sys/class/leds/GREEN/trigger" },
      { note: "Panelden de yakabilirsin (kartta ya da bilgisayarında):", cmd: "curl -s -X POST -H 'Content-Type: application/json' -d '{\"led\":\"green\",\"mode\":\"on\"}' http://192.168.7.2:8080/api/led" },
    ],
    source: {
      lang: "Python",
      file: "panel.py (panelin sunucusu)",
      link: "https://docs.kernel.org/leds/leds-class.html",
      linkText: "Linux LED sınıfı belgesi",
      code: `from pathlib import Path

def isik(ad, acik):
    # ad: "RED" ya da "GREEN"
    Path(f"/sys/class/leds/{ad}/brightness").write_text("1" if acik else "0")

isik("GREEN", True)   # yeşil ışığı yak
isik("GREEN", False)  # söndür`,
    },
  },
};
