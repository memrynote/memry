//! Unit tests of the Apple Notes importer's readers and converters, each case citing the
//! Electron test it ports. Fixtures are written here: protobuf with [`pb`], binary plists with
//! [`plist`] (a port of `locked-note-fixture.ts`'s `buildBinaryPlist`).

mod convert;
mod crypto;
mod guards;

/// A protobuf writer for fixtures.
pub(super) mod pb {
    pub fn varint(mut value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        while value >= 0x80 {
            out.push((value as u8) | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
        out
    }

    /// Field `number` as a varint.
    pub fn int(number: u32, value: u64) -> Vec<u8> {
        let mut out = varint(u64::from(number) << 3);
        out.extend(varint(value));
        out
    }

    /// Field `number` as length-delimited bytes (a string, bytes or a message).
    pub fn bytes(number: u32, value: &[u8]) -> Vec<u8> {
        let mut out = varint(u64::from(number) << 3 | 2);
        out.extend(varint(value.len() as u64));
        out.extend_from_slice(value);
        out
    }

    pub fn cat(parts: &[Vec<u8>]) -> Vec<u8> {
        parts.concat()
    }

    /// An `AttributeRun` of `length` units with `extra` fields.
    pub fn run(length: u64, extra: &[Vec<u8>]) -> Vec<u8> {
        let mut out = int(1, length);
        out.extend(extra.concat());
        out
    }

    /// `paragraphStyle` of a run.
    pub fn style(fields: &[Vec<u8>]) -> Vec<u8> {
        bytes(2, &fields.concat())
    }

    /// A `Note`: its text and runs.
    pub fn note(text: &str, runs: &[Vec<u8>]) -> Vec<u8> {
        let mut out = bytes(2, text.as_bytes());
        for run in runs {
            out.extend(bytes(5, run));
        }
        out
    }

    /// A `Document` holding `note`.
    pub fn document(text: &str, runs: &[Vec<u8>]) -> Vec<u8> {
        bytes(3, &note(text, runs))
    }
}

/// `buildBinaryPlist` of `locked-note-fixture.ts`: two-byte offsets and references.
pub(super) mod plist {
    pub enum P {
        Int(u32),
        Str(&'static str),
        Data(Vec<u8>),
        Uid(u8),
        Array(Vec<P>),
        Dict(Vec<(&'static str, P)>),
    }

    fn ref2(n: usize) -> [u8; 2] {
        [(n >> 8) as u8, n as u8]
    }

    fn length(marker: u8, len: usize) -> Vec<u8> {
        if len < 15 {
            vec![marker | len as u8]
        } else {
            vec![marker | 0x0f, 0x11, (len >> 8) as u8, len as u8]
        }
    }

    /// Writes `value` and its children depth first, as the fixture's `collect` and `walk` do;
    /// returns its object index.
    fn write(value: &P, objects: &mut Vec<Vec<u8>>) -> usize {
        let mine = objects.len();
        objects.push(Vec::new());
        let encoded = match value {
            P::Int(n) if *n < 256 => vec![0x10, *n as u8],
            P::Int(n) if *n < 65_536 => vec![0x11, (*n >> 8) as u8, *n as u8],
            P::Int(n) => [vec![0x12], n.to_be_bytes().to_vec()].concat(),
            P::Str(text) => [length(0x50, text.len()), text.as_bytes().to_vec()].concat(),
            P::Data(bytes) => [length(0x40, bytes.len()), bytes.clone()].concat(),
            P::Uid(at) => vec![0x80, *at],
            P::Array(items) => {
                let refs: Vec<usize> = items.iter().map(|item| write(item, objects)).collect();
                let mut out = length(0xa0, items.len());
                refs.iter().for_each(|at| out.extend(ref2(*at)));
                out
            }
            P::Dict(entries) => {
                let (mut keys, mut values) = (Vec::new(), Vec::new());
                for (key, value) in entries {
                    keys.push(write(&P::Str(key), objects));
                    values.push(write(value, objects));
                }
                let mut out = length(0xd0, entries.len());
                keys.iter()
                    .chain(&values)
                    .for_each(|at| out.extend(ref2(*at)));
                out
            }
        };
        objects[mine] = encoded;
        mine
    }

    pub fn build(root: &P) -> Vec<u8> {
        let mut objects = Vec::new();
        write(root, &mut objects);
        let mut out = b"bplist00".to_vec();
        let mut offsets = Vec::new();
        for object in &objects {
            offsets.push(out.len());
            out.extend(object);
        }
        let table = out.len();
        offsets.iter().for_each(|at| out.extend(ref2(*at)));
        let mut trailer = [0u8; 32];
        trailer[6] = 2;
        trailer[7] = 2;
        trailer[8..16].copy_from_slice(&(objects.len() as u64).to_be_bytes());
        trailer[24..32].copy_from_slice(&(table as u64).to_be_bytes());
        out.extend(trailer);
        out
    }
}
