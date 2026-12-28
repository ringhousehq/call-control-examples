// Reads and writes .wav files that hold sound in the format phones use: G.711 μ-law, 8,000 bytes a second.
const MU_LAW = 7;
const RATE = 8000;

/** The sound in a .wav file, without its header. */
export function fromWav(file: Buffer): Buffer {
  let isPhoneSound = false;
  // After 12 bytes of header come chunks: a name, a size, then that many bytes, padded to an even number.
  for (let at = 12; at + 8 <= file.length; ) {
    const name = file.toString("latin1", at, at + 4);
    const size = file.readUInt32LE(at + 4);
    const chunk = file.subarray(at + 8, at + 8 + size);
    if (name === "fmt ") {
      const [format, channels] = [chunk.readUInt16LE(0), chunk.readUInt16LE(2)];
      isPhoneSound = format === MU_LAW && channels === 1 && chunk.readUInt32LE(4) === RATE;
    }
    if (name === "data" && isPhoneSound) return chunk;
    at += 8 + size + (size % 2);
  }
  throw new Error(
    "The file is not in phone format. Convert it: ffmpeg -i song.mp3 -ar 8000 -ac 1 -c:a pcm_mulaw sound.wav",
  );
}

export function toWav(sound: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + sound.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); // the size of what describes the format
  header.writeUInt16LE(MU_LAW, 20);
  header.writeUInt16LE(1, 22); // one channel
  header.writeUInt32LE(RATE, 24); // samples a second
  header.writeUInt32LE(RATE, 28); // bytes a second
  header.writeUInt16LE(1, 32); // bytes a sample
  header.writeUInt16LE(8, 34); // bits a sample
  header.write("data", 36);
  header.writeUInt32LE(sound.length, 40);
  return Buffer.concat([header, sound]);
}
