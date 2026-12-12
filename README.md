# T3 Gemstone O1 Kontrol Paneli

Sürüm 1.1 · 12 Aralık 2026

Kartın **kendi üzerinde** çalışan bir web paneli. Kartı USB-C ile bir bilgisayara bağlayan herkes, tarayıcıda
**http://192.168.7.2:8080** adresini açarak kartını kontrol edip test edebilir. Bilgisayara program kurmak gerekmez.
İnternet de gerekmez. Panel Chrome, Firefox, Safari ve Edge'de; Windows, macOS ve Linux'ta çalışır.
Karta Waveshare 7" DSI dokunmatik ekran takılıysa panel açılışta ekranda da tam ekran açılır.

## Tek komutla kurulum (kartın üzerinde)

Kart internete bağlıyken kartta, `gemstone` kullanıcısıyla (şifre sorarsa kartın şifresini gir):

```sh
sudo apt-get update
sudo apt-get install -y git
git clone https://github.com/mehmetakiferdem/t3-gem-o1-panel
cd t3-gem-o1-panel
sudo ./setup.sh
```

İlk iki satır `git` için. Minimal imajda `git` kurulu gelmez ("git: command not found"). `sudo su` gerekmez;
`sudo` yeterli. `git clone` komutunu `sudo` olmadan çalıştır ki klasör senin kullanıcına ait olsun.

`setup.sh` şunları yapar:
1. Ekran için gereken paketleri kurar (`cage`, WebKit). Paketler zaten kuruluysa internet gerekmez.
2. Paneli `~/gemstone-panel` klasörüne kopyalar ve `gemstone-panel` servisi olarak kurar (port 8080).
3. Waveshare 7" ekranın **düzeltilmiş** overlay'ini (`overlay/`) `/boot/overlays`'e koyar ve `/boot/uEnv.txt`'ye
   ekler. Önce `uEnv.txt`'nin yedeğini alır.
4. Paneli dokunmatik ekranda açan `gemstone-kiosk` servisini kurar. Kart açılınca panel ekranda **şifre sormadan**
   açılır. Minimal ve Desktop imajlarında çalışır. Desktop imajında masaüstü giriş ekranı kapatılır, ekranı panel
   kullanır. Masaüstünü geri açmak için aşağıdaki "Dokunmatik ekran (kiosk)" bölümüne bak.

Betik sonunda isterse kartı yeniden başlat: `sudo reboot`.

**"Tamam" yazısını görmeden kartın gücünü kesme.** Kartın dosya sistemi yazılanları birkaç saniye bekletir. Güç o
arada kesilirse kopyalanan dosyalar boş kalır ve panel açılmaz; bu durumda `sudo ./setup.sh` komutunu tekrar çalıştır.

Seçenekler: `--ekransiz` yalnızca web panelini kurar; `--overlay-yok` overlay'e dokunmaz.

Kurulumdan sonra panel gerçek bir kartta doğrulanmalıdır: ekran, dokunmatik ve sensör sayfaları.

---

## 1. Panelde neler var?

| Sayfa | Ne yapar |
|---|---|
| **Kartı test et** | Sensörleri, sıcaklığı, belleği, bağlantıyı ve takılı cihazları kendiliğinden kontrol eder. Kullanıcıdan üç küçük adım ister: kartı sallamak, üstüne üflemek, ışıklara bakmak. |
| **Hareket ve eğim** | Hareket sensörünün (ICM-20948) canlı verisi: su terazisi, pusula, sarsıntı grafiği. "Yönü öğret", "Düzle" ve "Pusulayı ayarla" düğmeleri de burada. |
| **Sıcaklık ve nem** | HDC2010 sensörünün ölçümleri ve grafikleri. |
| **Hava basıncı** | LPS22DF sensörünün ölçümleri ve son 30 dakikanın grafiği. |
| **Işıklar** | Kırmızı ve yeşil kullanıcı LED'ini yakar, söndürür, yanıp söndürür. "Kartımı bul" düğmesi de var. |
| **Kartın sağlığı** | İşlemci sıcaklığı, işlemci yükü, bellek, depolama, çalışma süresi. |
| **Bağlantı** | USB, Ethernet ve Wi-Fi adresleri. |
| **Takılan cihazlar** | Kamera ve USB cihazlarını internetsiz tanır. Şerit kablolu kamera için canlı görüntü verir. Sürücüsü kapalı kamerayı fark eder. Pin başlığındaki I2C modüllerini tarar. |
| **Başlarken** | Gem Imager 1.2.0 ile karta işletim sistemi kurmanın resimli anlatımı. Önce DFU/eMMC yolu, ikinci yol SD kart. |
| **Karta bağlan** | Windows, Mac ve Linux'tan SSH ile karta girme, ilk komutlar, dosya gönderme ve VS Code. |

Her konu sayfasında bir **"Kodu göster"** düğmesi var. Merak eden öğrenci o ölçümün terminal komutlarını ve kaynak
kodunu görebilir.

---

## 2. Hızlı kurulum: Linux ya da macOS bilgisayardan (yaklaşık 3 dakika)

**Gerekenler:**
- Gem Imager ile **Desktop** ya da **Minimal** imaj yazılmış bir T3 Gemstone O1. Imager'daki ayarlarda **SSH** ve **Ethernet Gadget** açık olmalı.
- Veri taşıyan bir USB-C kablo.

1. Kartı USB-C ile bilgisayara tak ve 1–2 dakika açılmasını bekle.
2. Bu zip'i aç ve terminalde açılan klasöre gir:
   ```sh
   cd t3-gemstone-panel
   ```
3. Kurulum betiğini çalıştır:
   ```sh
   sh deploy/yeni-karta-kur.sh
   ```
   Kartın şifresini (Imager'da belirlenen) en fazla iki kez sorar. Betik sırayla şunları yapar:
   1. Kartı bulur.
   2. Eski SSH kimliğini temizler.
   3. Şifresiz giriş anahtarını kopyalar.
   4. Dosyaları gönderir.
   5. Paneli servis olarak kurar.
4. Tarayıcıda **http://192.168.7.2:8080** adresini aç.

Panel bundan sonra kart her açıldığında kendiliğinden başlar.

---

## 3. Elle kurulum: Windows ya da herhangi bir bilgisayardan

Windows 10 ve 11'de `ssh` ve `scp` hazır gelir. **PowerShell**'i aç ve zip'in açıldığı klasöre gir:

```powershell
cd C:\...\t3-gemstone-panel
```

**1. Eski kimliği temizle.** Bu adreste daha önce başka bir kart kullanıldıysa gerekir; hata verirse önemli değil.
```
ssh-keygen -R 192.168.7.2
```

**2. Kartta klasörü oluştur.** İlk soruya `yes` yaz, sonra kartın şifresini gir.
```
ssh gemstone@192.168.7.2 "mkdir -p ~/gemstone-panel"
```

**3. Dosyaları gönder:**
```
scp web/panel.py web/camera.py web/deviceinfo.py build/gemstone-sensord deploy/gemstone-panel.service deploy/install.sh deploy/70-gemstone-leds.rules gemstone@192.168.7.2:gemstone-panel/
scp -r web/static gemstone@192.168.7.2:gemstone-panel/
```

**4. Kur.** Kartın şifresini sorar.
```
ssh -t gemstone@192.168.7.2 "chmod 755 ~/gemstone-panel/install.sh ~/gemstone-panel/gemstone-sensord && sudo ~/gemstone-panel/install.sh"
```

**5. Aç:** Tarayıcıda **http://192.168.7.2:8080** adresine git.

Son satırda `Panel: http://…:8080` ve servis için `active (running)` görmelisin.

---

## 4. Nasıl çalışır?

```
 Tarayıcı (bilgisayar)                     T3 Gemstone O1
 ─────────────────────                     ──────────────────────────────────────────────
 index.html + app.js   ◄── HTTP :8080 ───►  panel.py  (Python 3, yalnız standart kütüphane + numpy)
 3D model (three.js)   ◄── SSE akışı ────     │
                           10/sn hareket      ├─ gemstone-sensord (C)  ── SPI ── ICM-20948 hareket + pusula
                           1/sn sistem        │                        ── SPI ── LPS22DF basınç
                                              ├─ /sys/bus/iio  ─────────────── HDC2010 sıcaklık/nem
                                              ├─ /proc, /sys/class/thermal ─── işlemci, bellek, sıcaklık
                                              ├─ camera.py   ── V4L2 ────────── IMX219 kamera (CSI0)
                                              ├─ deviceinfo.py ─ usb.ids, I2C ─ takılan cihazları tanıma
                                              └─ /sys/class/leds ────────────── kırmızı/yeşil LED
```

- **panel.py** hem web sayfasını sunar hem de verileri toplar. Kartın imajında olmayan hiçbir pakete ihtiyaç duymaz.
- **gemstone-sensord**, SPI'daki hareket ve basınç sensörlerini saniyede 100 kez okur. Mahony filtresiyle eğimi ve
  yönü hesaplar ve sonuçları JSON satırları olarak panel.py'ye verir. Panel bu programı kendisi başlatır; program
  kapanırsa yeniden başlatır.
- **Canlı veri**, Server-Sent Events (`/api/stream`) ile tarayıcıya akar. Sayfa yenilenmeden güncellenir.
- **3D model**, T3'ün `hardware` deposundaki `t3_gemstone_o1.glb` dosyasının web için küçültülmüş hâlidir
  (26 MB → 0,9 MB). three.js ile kartın kendisinden sunulur.
- **Kamera önizlemesi:** İmajda GStreamer, OpenCV ve v4l-utils yok. Bu yüzden `camera.py` kamera hattını doğrudan
  V4L2 çağrılarıyla kurar: SRGGB8, 1920×1080. Ham Bayer görüntüden numpy ile 480×270 renkli bir kare üretir ve
  sayfaya PNG olarak gönderir. Hızı saniyede yaklaşık 8 karedir. Kamera yalnızca biri bakarken çalışır.
- **Cihaz tanıma:**
  - USB adları kartta zaten kurulu olan `usb.ids` listesinden okunur. Arduino, ESP32, ODrive, Pixhawk, RealSense
    gibi proje kartları için ayrıca kısa açıklamalar yazılıdır.
  - Sürücüsü kapalı bir CSI kamera, kimlik kaydı okunarak tanınır (örneğin IMX219 = 0x0219).
  - Pin başlığındaki I2C1 (`mcu_i2c0`) istenince taranır.

---

## 5. Klasörler

```
t3-gemstone-panel/
├── README.md                 bu dosya
├── LISANSLAR.md               kullanılan dış kaynaklar ve lisansları
├── web/
│   ├── panel.py               sunucu (karttaki adı: ~/gemstone-panel/panel.py)
│   ├── camera.py              CSI kamera önizlemesi
│   ├── deviceinfo.py          USB / CSI / I2C cihaz tanıma
│   └── static/                sayfa: index.html, app.js, style.css, 3D model, görseller, three.js
├── sensord/                   gemstone-sensord'un C kaynak kodu ve Makefile
├── build/gemstone-sensord     derlenmiş hâli (aarch64, karta hazır)
└── deploy/
    ├── yeni-karta-kur.sh      bilgisayardan tek komutla kurulum (Linux/macOS)
    ├── install.sh             kartta çalışan kurulum (sudo)
    ├── gemstone-panel.service systemd servisi
    └── 70-gemstone-leds.rules LED izni için udev kuralı
```

Kurulumdan sonra kartta her şey `/home/gemstone/gemstone-panel/` altında durur. Pusula ayarı da aynı klasöre
`imu_mag_cal.conf` adıyla kaydedilir.

---

## 6. Güncelleme ve kaldırma

**Güncelleme:** Bilgisayardan 2. ya da 3. bölümdeki adımları tekrar et. Dosyalar üzerine yazılır, servis yeniden
başlar, pusula ayarı korunur. Tarayıcıda **Ctrl+Shift+R** ile sayfayı yenile.

**Durum ve kayıtlar (kartta):**
```sh
systemctl status gemstone-panel
journalctl -u gemstone-panel -b
```

**Kaldırma (kartta):**
```sh
sudo systemctl disable --now gemstone-panel
sudo rm /etc/systemd/system/gemstone-panel.service /etc/udev/rules.d/70-gemstone-leds.rules
sudo systemctl daemon-reload
rm -rf ~/gemstone-panel
```

---

## 7. Sensör programını yeniden derlemek

`build/gemstone-sensord` hazır gelir; yalnızca `sensord/` içindeki C kodunu değiştirirsen derlemen gerekir.

**Bilgisayarda, T3'ün araç zinciriyle** ([github.com/t3gemstone/examples](https://github.com/t3gemstone/examples)
deposundaki `setup.sh` ve `devbox` ile kurulan çapraz derleyici):
```sh
source <examples-klasörü>/build/ubuntu-jammy/env
cd sensord && make            # çıktı: ../build/gemstone-sensord
```

**Ya da doğrudan kartta** (kartta `gcc` varsa; yoksa önce `sudo apt install build-essential`, bu adım internet ister):
```sh
cd sensord && make
```

Kartta çalışan programı değiştirmek için:
```sh
scp build/gemstone-sensord gemstone@192.168.7.2:gemstone-panel/gemstone-sensord.new
ssh gemstone@192.168.7.2 'cd ~/gemstone-panel && mv gemstone-sensord.new gemstone-sensord && pkill -f "^/home/gemstone/gemstone-panel/gemstone-sensord"'
```
Panel programı birkaç saniye içinde yeniden başlatır.

---

## 8. API

Tümü `http://192.168.7.2:8080` altındadır. Veri biçimi JSON'dur.

| Yol | Ne döner / ne yapar |
|---|---|
| `GET /api/snapshot` | Bilinen her şey (hareket, sistem, cihazlar, LED'ler, pusula ayarı) ve geçmiş verileri |
| `GET /api/stream` | SSE: `motion` olayı saniyede 10, `system` olayı saniyede 1 |
| `GET /api/health` | `{"ok": true}` |
| `GET /api/camera/frame` | Kameradan tek bir PNG kare (kamera ilk istekte açılır, 5 sn istek gelmezse kapanır) |
| `POST /api/led` | `{"led": "red"\|"green"\|"both", "mode": "on"\|"off"\|"blink"}` |
| `POST /api/magcal` | `{"action": "start"\|"cancel"\|"clear"}`: pusula ayarı |
| `POST /api/imu` | `{"action": "reset"}`: hareket sensörü programını yeniden başlatır |
| `POST /api/devices` | `{"action": "scan"}`: sürücüsü kapalı kamerayı ve pin başlığındaki I2C cihazlarını arar |

Örnek, yeşil ışığı yakmak:
```sh
curl -X POST -H 'Content-Type: application/json' -d '{"led":"green","mode":"on"}' http://192.168.7.2:8080/api/led
```

---

## 9. Güvenlik ve izinler

- Servis `gemstone` kullanıcısıyla, systemd korumalarıyla çalışır: `ProtectSystem=strict`, `NoNewPrivileges`,
  `ProtectKernelTunables`. Yazabildiği tek yerler kendi klasörü ve kırmızı/yeşil LED'dir.
- Panel kartta yalnızca şunları değiştirebilir: kırmızı ve yeşil LED, pusula ayar dosyası, sensör programının
  yeniden başlatılması. Başka bir ayara dokunmaz, komut çalıştırmaz.
- `POST` istekleri yalnızca panelin kendi sayfasından kabul edilir. `Content-Type: application/json` zorunludur ve
  `Origin` sunucunun kendisi olmalıdır. Bu, başka bir web sitesinin karta istek göndermesini engeller.
- **Panelde kullanıcı girişi yoktur.** Kart aynı Wi-Fi ya da Ethernet ağındaki herkes tarafından görülebilir;
  LED'leri değiştirmek gibi işlemleri de yapabilirler. Kalabalık bir ağda kullanılacaksa paneli yalnızca USB
  bağlantısına açmak için servis dosyasındaki `--port 8080` satırına `--bind 192.168.7.2` eklenebilir.

---

## 10. Kartta yapılan bir kerelik donanım ayarları

Bunlar panelin değil, işletim sisteminin ayarlarıdır. `/boot/uEnv.txt` içindeki `overlays=` satırının sonuna eklenir
ve kartın yeniden başlatılması gerekir. Panel, gereken komutu kendi sayfasında da gösterir.

- **Raspberry Pi Kamera V2 (IMX219)**, Ethernet'e **uzak** konnektörde (CSI0):
  ```sh
  sudo cp /boot/uEnv.txt /boot/uEnv.txt.yedek
  sudo sed -i '/^overlays=/ s/$/ k3-am67a-t3-gem-o1-csi0-imx219.dtbo/' /boot/uEnv.txt
  sudo reboot
  ```
- **Waveshare DSI ekran**, Ethernet'e **yakın** konnektörde (DSI0). Örneğin 10,1 inç için
  `k3-am67a-t3-gem-o1-dsi-waveshare-10-1inch-panel.dtbo`. Desteklenen ekranların listesi: `ls /boot/overlays | grep dsi`.
- **Waveshare 7" ekran için uyarı:** İmajdaki `k3-am67a-t3-gem-o1-dsi-waveshare-7inch-panel.dtbo`, ekranı ve
  dokunmatiği yanlış I2C hattına (`mcu_i2c0`) bağlar; ekran açılmaz. Bu depodaki
  `overlay/k3-am67a-t3-gem-o1-dsi-waveshare-7inch-panel-fix.dtbo` doğru hattı (`dsi0_csi1_i2c`) kullanır ve kartta
  çalıştığı görülmüştür. Ekran 1024×600, dokunmatik Goodix GT911'dir. `setup.sh` bu overlay'i kendisi kurar.

### Dokunmatik ekran (kiosk)

`gemstone-kiosk` servisi `tty1`'de `cage` (Wayland) içinde `kiosk/kiosk.py`'yi çalıştırır. Bu, adres çubuğu olmayan
tam ekran bir WebKit tarayıcıdır.
- GPU sürücüsü olmadığı için yazılımla çizer (`WLR_RENDERER=pixman`). İşlemciyi yormamak için WebGL kapalıdır.
  Bu yüzden panelde 3D görünüm yoktur.
- Bu WebKit sürümü `cage` altında dokunuşları sayfaya iletmez. `kiosk.py` bu yüzden dokunuşları kendisi alır:
  kısa dokunuş tıklama olur, sürükleme kaydırma olur.
- Kayıtlar: `journalctl -u gemstone-kiosk -b`. Kapatmak: `sudo systemctl disable --now gemstone-kiosk`.
- Desktop imajında masaüstünü geri açmak (örneğin giriş ekranı `gdm3` ise):
  ```sh
  sudo systemctl disable gemstone-kiosk
  sudo systemctl enable gdm3
  sudo systemctl set-default graphical.target
  sudo reboot
  ```

---

## 11. Bilinen sınırlamalar ve açık işler

- **Pusula her kartta bir kez ayarlanmalı.** "Hareket ve eğim" sayfasında **Pusulayı ayarla** düğmesine basılır,
  kart bir dakika her yöne çevrilir. Ayar yapılmadan pusula yön göstermez; eğim ölçümü bundan etkilenmez.
- **Pusula çipinin takılması düzeltildi.** AK09916 pusula çipi, sensör programı kapanırken açık bırakılan I2C
  yöneticisi yüzünden takılıyordu. Kart yeniden başlatılsa bile ancak güç tamamen kesilince düzeliyordu. Sürücüde
  (`icm20948_aux_quiesce`) düzeltildi; 5 yeniden başlatma ve 1 tam yeniden açılışta sorun çıkmadı. Takılmış bir çip
  yine de bir kez güç kesilerek kurtarılmalıdır.
- **Su terazisinin eğilme yönü** sensörün karttaki yerleşimine göre ayarlanmalı. Su terazisi kartın tersine eğiliyorsa
  **Yönü öğret** düğmesi bir kez kullanılır; ayar tarayıcıda saklanır. Varsayılan yön gerçek kartta doğrulanmadı.
- **Kamera önizlemesi** şimdilik yalnızca CSI0'daki IMX219 içindir: 480×270, saniyede yaklaşık 8 kare, renkler
  yazılımla hesaplanır. USB kameralar tanınır ve listelenir, ama önizlemeleri yok. Donanım ISP'si (`tiovxisp`) ile
  daha yüksek kalite, T3'ün Edge-AI paketleri kuruluysa mümkündür.
- **Waveshare 10.1inch DSI LCD (C)** ile yapılan denemede ekran simsiyah kaldı. Çekirdek ve masaüstü tarafında her
  şey doğru görünüyordu: panel sürücüsü yüklü, 1280×800, arka ışık ve dokunmatik çalışıyor. En olası sebep, ekranın
  ayrı 5 V beslemesinin (40 pin başlığın pin 2 ve 6'sına giden kablo) bağlı olmaması. Doğrulanmadı.
- **Kartın saati** internet ve RTC pili olmadan yanlış başlar. Bu panelin işleyişini etkilemez; yalnızca kayıtlardaki
  tarihler yanlış görünür.
- Pinlere doğrudan bağlanan motorlar ve sensörler (GPIO/PWM) kendini tanıtamaz; panel bunları gösteremez. USB ya da
  I2C ile bağlı motor sürücü kartları görünür.

---

## 12. Sorun giderme

| Belirti | Ne yapılır |
|---|---|
| `192.168.7.2` açılmıyor | Kart yeni açıldıysa 1–2 dakika bekle. Başka bir USB-C kablo dene; yalnız şarj eden kablolar veri taşımaz. Imager'da **Ethernet Gadget** açık olmalı. |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | Karta yeniden imaj yazıldığında olur. `ssh-keygen -R 192.168.7.2` ile eski kimliği sil. |
| Sayfa eski görünüyor | Tarayıcıda **Ctrl+Shift+R**. |
| "Hareket sensöründen ölçüm alınamıyor" | Kartta `journalctl -u gemstone-panel -b` kayıtlarına bak; sensör programı birkaç saniyede kendini yeniden başlatır. |
| Pusula "çip çalışmıyor" diyor | Kartı kapat (`sudo poweroff`), kabloyu 10 saniye çıkar, tekrar tak. |
| Işık düğmeleri gri | `install.sh` hiç çalıştırılmamış. 2. ya da 3. bölümdeki kurulum adımını yap. |
| Kamera listede ama görüntü yok | Kamera önizlemesi aynı anda yalnızca tek bir programa açılabilir. Kamerayı kullanan başka bir program varsa kapat. |

---

## 13. Kaynaklar

Kartın teknik bilgileri, 3D modeli, fotoğrafları ve kurulum görselleri T3 Gemstone'un kendi açık kaynak
depolarından alındı: [docs.t3gemstone.org](https://docs.t3gemstone.org) ve
[github.com/t3gemstone](https://github.com/t3gemstone). Ayrıntılar için `LISANSLAR.md` dosyasına bak.
