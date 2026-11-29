module.exports = {
  presets: [
    [
      'babel-preset-expo',
      {
        // Enable the unstable TransformImportMeta polyfill required by packages
        // that use import.meta on Hermes / React Native.
        unstable_transformImportMeta: true,
        // Ensure all .mjs files are transformed
        inlineRequires: true,
      },
    ],
  ],
};
