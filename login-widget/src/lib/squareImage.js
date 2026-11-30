// A profile photo, made ready for upload: centre-cropped to a square,
// scaled to 512px, re-encoded as JPEG.
//
// ⚠️ THE RE-ENCODE IS ALSO THE PRIVACY STEP. A phone photo carries EXIF, and
// EXIF can carry the GPS position it was taken at; uploading the original
// would publish where the member lives next to their name. Drawing through a
// canvas keeps only the pixels. It also keeps the upload small on a phone
// connection, and turns a 12-megapixel original into what an avatar needs.
//
// ⚠️ NO blob: URL, BECAUSE THE SITE'S CSP REFUSES ONE FOR IMAGES (img-src is
// data: and https: only). The file is decoded with createImageBitmap, which
// needs no URL, with a data: URL as the fallback for a browser that lacks it;
// the preview the onboarding shows is a data: URL for the same reason.

export const AVATAR_SIDE = 512

async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file) } catch {}
  }
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result)
    r.onerror = () => reject(new Error('read failed'))
    r.readAsDataURL(file)
  })
  return await new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('decode failed'))
    img.src = dataUrl
  })
}

/**
 * @param {File} file
 * @returns {Promise<{ file: File, preview: string }>} the JPEG to upload and
 *   a data: URL of it to show
 */
export async function squareAvatar(file, side = AVATAR_SIDE) {
  if (!file || !/^image\//.test(file.type || '')) {
    throw new Error('That file is not an image. Choose a JPG, PNG or GIF.')
  }
  let src
  try { src = await decode(file) } catch {
    throw new Error('That image could not be opened here. Try a JPG or PNG.')
  }
  const w = src.width || src.naturalWidth
  const h = src.height || src.naturalHeight
  if (!w || !h) throw new Error('That image could not be opened here. Try a JPG or PNG.')
  const crop = Math.min(w, h)
  const out = Math.min(side, crop)
  const canvas = document.createElement('canvas')
  canvas.width = out
  canvas.height = out
  const ctx = canvas.getContext('2d')
  // JPEG has no transparency; a transparent PNG would otherwise go black.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, out, out)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, (w - crop) / 2, (h - crop) / 2, crop, crop, 0, 0, out, out)
  try { src.close?.() } catch {}
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))
  if (!blob) throw new Error('That image could not be prepared. Try another one.')
  return {
    file: new File([blob], 'avatar.jpg', { type: 'image/jpeg' }),
    preview: canvas.toDataURL('image/jpeg', 0.88),
  }
}
