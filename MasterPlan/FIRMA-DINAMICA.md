# Firma manuscrita dinámica (`prestige-dynsig/v1`)

Además de la imagen PNG, el lienzo de firma autógrafa captura **cómo** se trazó: posición, tiempo y presión de
cada punto. Ese trazo es un dato biométrico, así que Prestige **no lo guarda en claro**: lo cifra para una llave de
custodia cuya parte privada solo tiene SeguriData, fuera de línea.

## Qué NO es

No es el binario ISO/IEC 19794-7. Esa norma es de pago y sin su texto no se puede codificar con certeza; escribir
"algo parecido" sería simularla. El formato es propio, cerrado y documentado aquí, con los mismos canales básicos
que pide la norma (X, Y, T, P). Si SeguriData compra la norma, la conversión es un paso aparte sobre estos datos.

## Formato en claro

```json
{
  "format": "prestige-dynsig/v1",
  "canvas": { "width": 600, "height": 200, "devicePixelRatio": 2 },
  "pointerType": "pen",
  "strokes": [ { "points": [[12.5, 40.0, 0, 0.42], [13.1, 41.2, 8, 0.47]] } ],
  "capturedAt": "2026-12-07T18:00:00.000Z"
}
```

- `points`: `[x, y, t, p]`. `x`/`y` en píxeles CSS del lienzo; `t` en ms desde el primer punto de la firma;
  `p` presión de 0 a 1 (con mouse y muchas pantallas el navegador reporta 0.5 constante: en ese caso
  `hasPressure` sale `false` en la evidencia).
- `pointerType`: `mouse`, `pen`, `touch` o `unknown` (lo informa el navegador).
- Límites: 60 trazos y 20 000 puntos.

## Sobre cifrado (adjunto del PDF)

Se incrusta en el PDF firmado como `firma-dinamica-<firmante>.dynsig.json`:

| Campo | Contenido |
|---|---|
| `v`, `format`, `alg` | `1`, `prestige-dynsig/v1`, `RSA-OAEP-256+A256GCM` |
| `kid` | SHA-256 (hex) del SPKI DER de la llave pública de custodia |
| `aad` | `<id de solicitud>\|<id de firmante>\|<SHA-256 del documento>` (autenticado por GCM: el sobre no se puede mover a otra firma ni a otro documento) |
| `wrappedKey` | llave AES-256 aleatoria cifrada con RSA-OAEP (SHA-256), base64 |
| `iv`, `tag`, `ciphertext` | AES-256-GCM, base64 |

En la evidencia (`evidence.json` → `ceremonies`, `kind=DYNAMIC_SIGNATURE`) quedan `plainSha256` (hash del texto en
claro), el nombre del adjunto y estadísticas sin datos biométricos (trazos, puntos, duración, si hubo presión).

## Configuración

`DYNSIG_ESCROW_PUBLIC_KEY` (PEM; los saltos de línea pueden ir como `\n`) o `DYNSIG_ESCROW_PUBLIC_KEY_FILE`.
RSA de al menos 3072 bits; si no lo es, el BFF falla al firmar con un error claro. Sin llave configurada se guarda
solo el PNG y el BFF lo deja en el log como advertencia.

Generar el par (en un equipo fuera de línea, nunca en el servidor):

```bash
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -aes-256-cbc -out dynsig-escrow.key.pem
openssl pkey -in dynsig-escrow.key.pem -pubout -out dynsig-escrow.pub.pem
awk 'NF {printf "%s\\n", $0}' dynsig-escrow.pub.pem   # una sola línea para el archivo de entorno
```

## Peritaje: descifrar

```bash
pdfdetach -list documento-firmado.pdf
pdfdetach -save 1 -o firma.dynsig.json documento-firmado.pdf
DYNSIG_KEY_PASSPHRASE='…' node backend/bff/scripts/dynsig-decrypt.mjs firma.dynsig.json dynsig-escrow.key.pem > trazo.json
```

El script comprueba que la llave corresponde al `kid`, autentica el `aad` y el `tag`, e imprime en stderr el
SHA-256 del texto en claro para cotejarlo con `plainSha256` de la evidencia.
