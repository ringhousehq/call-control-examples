// Loaded into the TypeScript apps, so that a test can ask how much memory they hold.
process.on("SIGUSR2", () => {
  globalThis.gc?.();
  console.log(`Memory in use: ${(process.memoryUsage().heapUsed / 1e6).toFixed(2)} MB`);
});
