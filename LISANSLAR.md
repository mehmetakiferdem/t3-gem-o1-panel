# Kullanılan dış kaynaklar

| Parça | Nereden | Lisans |
|---|---|---|
| three.js r170 (`web/static/vendor/three.module.min.js` ve `vendor/addons/`) | github.com/mrdoob/three.js | MIT; metni `web/static/vendor/THREE-LICENSE.txt` |
| meshoptimizer çözücüsü (`vendor/addons/libs/meshopt_decoder.module.js`) | three.js ile birlikte gelir (github.com/zeux/meshoptimizer) | MIT |
| Kartın 3D modeli (`web/static/model/t3-gem-o1.glb`) | github.com/t3gemstone/hardware, `3d/t3_gemstone_o1.glb`; gltf-transform ile küçültüldü | T3 Vakfı. Depoda ayrı bir lisans dosyası yok. |
| Kart fotoğrafları (`img/kart-*.webp`, `img/kart-on.jpg`) | github.com/t3gemstone/hardware, `images/` | T3 Vakfı. Depoda ayrı bir lisans dosyası yok. |
| Logolar (`img/t3-gemstone-logo*.png`, `img/t3-vakfi.svg`) | github.com/t3gemstone/docs `logo/`, github.com/t3gemstone/hardware | T3 Vakfı markası |
| Arka plan görseli (`img/teknofest-arka.jpg`) | github.com/t3gemstone/.github, `profile/teknofest.png` (kenar çerçevesi kırpıldı) | T3 Vakfı |
| Kurulum rehberi görselleri (`img/rehber/`) | github.com/t3gemstone/docs, `images/` | Apache-2.0 |
| `sensord/icm20948.*`, `sensord/ahrs.*`, `sensord/mag_cal.*` (T3'ün `imu` örneğinden; bu panel için düzeltmeler eklendi) | github.com/t3gemstone/examples | Apache-2.0, Copyright (c) 2025 T3 Foundation |

Panelin kendi kodu T3 Vakfı'na teslim edilmiştir: `web/*.py`, `web/static/*.js`, `*.css`, `*.html`,
`sensord/sensord.c`, `sensord/lps22df.*`, `sensord/lpsdump.c` ve `deploy/`. Python ve C dosyalarının başlığında SPDX
olarak Apache-2.0 yazar; web dosyalarında başlık yoktur. Nihai lisans kararı T3 Vakfı'na aittir.

USB aygıt adları çalışma anında kartın kendi `/usr/share/misc/usb.ids` dosyasından okunur (usbutils, kartın
imajında hazır gelir). Bu paketle dağıtılmaz.
