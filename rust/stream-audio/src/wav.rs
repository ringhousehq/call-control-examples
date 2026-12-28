//! Reads and writes .wav files in the format phones use: G.711 μ-law.

use anyhow::{Result, bail};

/// How a .wav file describes that format.
#[rustfmt::skip]
const PHONE_FORMAT: [u8; 16] = [
    7, 0, // μ-law
    1, 0, // one channel
    0x40, 0x1f, 0, 0, // 8,000 samples a second
    0x40, 0x1f, 0, 0, // 8,000 bytes a second
    1, 0, // bytes a sample
    8, 0, // bits a sample
];

/// The sound in a .wav file, without its header.
pub fn from_wav(file: &[u8]) -> Result<&[u8]> {
    let mut is_phone_sound = false;
    // After a 12-byte header come chunks: a name, a size, then the bytes, padded to an even number.
    let mut rest = file.get(12..).unwrap_or_default();
    while let Some((name, after)) = rest.split_first_chunk::<4>()
        && let Some((size, after)) = after.split_first_chunk::<4>()
    {
        let size = u32::from_le_bytes(*size) as usize;
        let chunk = &after[..size.min(after.len())];
        match name {
            b"fmt " => is_phone_sound = chunk.starts_with(&PHONE_FORMAT[..8]),
            b"data" if is_phone_sound => return Ok(chunk),
            _ => {}
        }
        rest = after.get(size + size % 2..).unwrap_or_default();
    }
    bail!(
        "The file is not in phone format. Convert it: ffmpeg -i song.mp3 -ar 8000 -ac 1 -c:a pcm_mulaw sound.wav"
    )
}

pub fn to_wav(sound: &[u8]) -> Vec<u8> {
    let size = sound.len() as u32;
    let parts: [&[u8]; 8] = [
        b"RIFF",
        &(36 + size).to_le_bytes(),
        b"WAVEfmt ",
        &(PHONE_FORMAT.len() as u32).to_le_bytes(),
        &PHONE_FORMAT,
        b"data",
        &size.to_le_bytes(),
        sound,
    ];
    parts.concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sound_is_the_same_after_writing_and_reading_it() {
        for sound in [&[][..], &[1, 2, 3], &[0, 255, 127, 128]] {
            assert_eq!(from_wav(&to_wav(sound)).unwrap(), sound);
        }
    }

    #[test]
    fn a_file_in_another_format_or_cut_short_is_refused() {
        let file = to_wav(&[1, 2, 3]);
        let mut stereo = file.clone();
        stereo[22] = 2;
        assert!(from_wav(&stereo).is_err());
        for length in 0..40 {
            assert!(from_wav(&file[..length]).is_err());
        }
    }
}
