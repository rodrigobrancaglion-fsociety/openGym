// A second QR decoder for photos with perspective, shadows or a logo over the code.
// Loaded only when the usual browser reader cannot identify the image.
export async function decodeQrFallback({ data, width, height }) {
  const { RGBLuminanceSource, HybridBinarizer, BinaryBitmap, QRCodeReader, DecodeHintType } = await import('@zxing/library')
  const luminance = new Uint8ClampedArray(width * height)
  for (let i = 0, j = 0; j < luminance.length; i += 4, j++) {
    luminance[j] = (data[i] + 2 * data[i + 1] + data[i + 2]) >> 2
  }
  try {
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(luminance, width, height)))
    const result = new QRCodeReader().decode(bitmap, new Map([[DecodeHintType.TRY_HARDER, true]]))
    return result.getText() || null
  } catch { return null }
}
