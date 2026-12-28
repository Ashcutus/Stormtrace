(() => {
  "use strict";
  /** Pixels of a downloaded picture. */
  async function decodeImage(blob) {
    const picture = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = picture.width; canvas.height = picture.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(picture, 0, 0);
      const pixels = context.getImageData(0, 0, picture.width, picture.height);
      canvas.width = canvas.height = 0; // Gives the memory back at once.
      return pixels;
    } finally { picture.close(); }
  }
  globalThis.StormtraceLightningFeed = { create: globalThis.StormtraceCore.createLightningFeed, decodeImage };
})();
