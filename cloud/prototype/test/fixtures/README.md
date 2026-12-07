# Synthetische Bildfixtures

`images.json` enthält Base64 ausschließlich lokal erzeugter Testdaten:
ein 3×2-JPEG aus einer einfarbigen Pillow-Fläche (`logo`), einen manuell aus
IHDR/IDAT/IEND mit CRC aufgebauten 2×2-Adam7-PNG sowie ein überbreites PNG.
`rgba16-max` ist ein 4000×4000-RGBA16-PNG: 4000 Null-Scanlines à 32001 Bytes
werden mit zlib komprimiert. Die komprimierte Datei ist klein, ihr Raster wäre
128 MB groß. Der Test prüft deshalb echten begrenzten Streaming-Inflate.
Keine realen Profile, Logos, Unterschriften oder Nutzerdaten werden verwendet.
