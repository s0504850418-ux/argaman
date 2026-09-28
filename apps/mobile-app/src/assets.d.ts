/**
 * Metro turns a static image import into an asset id (a number handed to
 * `Image source`). Expo's own types leave the module shape to the app, so
 * this is it — without it, `import logo from '…png'` is an error type.
 */
declare module '*.png' {
  const asset: number;
  export default asset;
}
