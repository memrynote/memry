//! Published TinyASR gzip files. The desktop and worker share the same allowlist.
use std::path::Path;

pub const REPO: &str = "TelegramMessenger/TinyASR";
pub const REVISION: &str = "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239";

#[derive(Clone, Copy)]
pub struct Asset {
    pub name: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}

impl Asset {
    pub fn present(self, dir: &Path) -> bool {
        dir.join(self.name)
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == self.size)
    }
}

pub struct Pack {
    pub languages: &'static [&'static str],
    pub file: Asset,
}

pub const LID: Asset = Asset {
    name: "tinylid.bin.gz",
    size: 3877996,
    sha256: "40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876",
};
pub const VAD: Asset = Asset {
    name: "silero_vad.onnx.gz",
    size: 1936861,
    sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
};

// Each language has one owner, including English and Bengali which also occur in other packs.
pub static PACKS: &[Pack] = &[
    Pack {
        languages: &["en", "ru", "uk"],
        file: Asset {
            name: "en-ru-uk.tzf.gz",
            size: 33400935,
            sha256: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
        },
    },
    Pack {
        languages: &["am"],
        file: Asset {
            name: "am.tzf.gz",
            size: 36730123,
            sha256: "51a75b6df8bdc1b1d220015c5a9849499dfe63b8e1c59b7e9d4fa5777f6bb827",
        },
    },
    Pack {
        languages: &["ar"],
        file: Asset {
            name: "ar.tzf.gz",
            size: 31288180,
            sha256: "ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3",
        },
    },
    Pack {
        languages: &["be"],
        file: Asset {
            name: "be.tzf.gz",
            size: 36771925,
            sha256: "550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744",
        },
    },
    Pack {
        languages: &["bg", "sr", "hr", "bs", "sl", "mk"],
        file: Asset {
            name: "bg-sr-hr-bs-sl-mk.tzf.gz",
            size: 36792910,
            sha256: "5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189",
        },
    },
    Pack {
        languages: &["bn"],
        file: Asset {
            name: "bn.tzf.gz",
            size: 35834382,
            sha256: "acf676cdf33b97072f83224a5af7af105f1a4d86d7e448b6a4afc5d387cba791",
        },
    },
    Pack {
        languages: &["el"],
        file: Asset {
            name: "el.tzf.gz",
            size: 35845004,
            sha256: "d3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361",
        },
    },
    Pack {
        languages: &["es", "it", "pt"],
        file: Asset {
            name: "en-es-it-pt.tzf.gz",
            size: 32201841,
            sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
        },
    },
    Pack {
        languages: &["km"],
        file: Asset {
            name: "en-km.tzf.gz",
            size: 30127841,
            sha256: "3c967ecf85208ef859f8610084df306b844f01a82f072aeda1413f960774d590",
        },
    },
    Pack {
        languages: &["fa"],
        file: Asset {
            name: "fa.tzf.gz",
            size: 35815690,
            sha256: "88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f",
        },
    },
    Pack {
        languages: &["fr", "de"],
        file: Asset {
            name: "fr-de.tzf.gz",
            size: 32274593,
            sha256: "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226",
        },
    },
    Pack {
        languages: &["gu", "pa", "si", "or", "as"],
        file: Asset {
            name: "gu-bn-pa-si-or-as.tzf.gz",
            size: 38290793,
            sha256: "5199fb8981ed019731d7baa1b078043607814b9c10ee76f0ef741a4583d9c83d",
        },
    },
    Pack {
        languages: &["he"],
        file: Asset {
            name: "he.tzf.gz",
            size: 37799563,
            sha256: "dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365",
        },
    },
    Pack {
        languages: &["hi", "mr", "ur"],
        file: Asset {
            name: "hi-mr-ur.tzf.gz",
            size: 31845582,
            sha256: "e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed",
        },
    },
    Pack {
        languages: &["hu", "fi", "et"],
        file: Asset {
            name: "hu-fi-et.tzf.gz",
            size: 37774766,
            sha256: "1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353",
        },
    },
    Pack {
        languages: &["id", "ms"],
        file: Asset {
            name: "id-ms.tzf.gz",
            size: 31307736,
            sha256: "5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac",
        },
    },
    Pack {
        languages: &["ja"],
        file: Asset {
            name: "ja.tzf.gz",
            size: 38764152,
            sha256: "a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7",
        },
    },
    Pack {
        languages: &["ka", "hy"],
        file: Asset {
            name: "ka-hy.tzf.gz",
            size: 36813389,
            sha256: "28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b",
        },
    },
    Pack {
        languages: &["kk", "ky"],
        file: Asset {
            name: "kk-ky.tzf.gz",
            size: 37766858,
            sha256: "9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12",
        },
    },
    Pack {
        languages: &["ko"],
        file: Asset {
            name: "ko.tzf.gz",
            size: 37771646,
            sha256: "90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0",
        },
    },
    Pack {
        languages: &["kmr", "ckb"],
        file: Asset {
            name: "ku.tzf.gz",
            size: 36787158,
            sha256: "142e1985f19571e75761fecd7d40d27d67f6c21090e4245cdebbb28205b08ae8",
        },
    },
    Pack {
        languages: &["lt", "lv"],
        file: Asset {
            name: "lt-lv.tzf.gz",
            size: 36807639,
            sha256: "908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991",
        },
    },
    Pack {
        languages: &["mn"],
        file: Asset {
            name: "mn.tzf.gz",
            size: 36715471,
            sha256: "4ad0c074a4996f2e7de27a96504b5967fb53dc218b1c701c7c7b34d87f50f295",
        },
    },
    Pack {
        languages: &["my"],
        file: Asset {
            name: "my.tzf.gz",
            size: 35838550,
            sha256: "d0deec7b8c745e5f66424c3b98e745d300b0c5f881372a040216dfcbdffda7ce",
        },
    },
    Pack {
        languages: &["nl", "sv", "no", "da", "is", "af"],
        file: Asset {
            name: "nl-sv-no-da-is-af.tzf.gz",
            size: 38278216,
            sha256: "f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234",
        },
    },
    Pack {
        languages: &["pl", "cs", "sk"],
        file: Asset {
            name: "pl-cs-sk.tzf.gz",
            size: 31813763,
            sha256: "66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd",
        },
    },
    Pack {
        languages: &["ro", "sq"],
        file: Asset {
            name: "ro-sq.tzf.gz",
            size: 36809390,
            sha256: "3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91",
        },
    },
    Pack {
        languages: &["ta", "te", "kn", "ml"],
        file: Asset {
            name: "ta-te-kn-ml.tzf.gz",
            size: 38749394,
            sha256: "650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853",
        },
    },
    Pack {
        languages: &["tg"],
        file: Asset {
            name: "tg.tzf.gz",
            size: 36742394,
            sha256: "362f72d70df36b7c7dfeb78b440165d2c3035468dcb39eed0997aa371ebe2f69",
        },
    },
    Pack {
        languages: &["th", "lo"],
        file: Asset {
            name: "th-lo.tzf.gz",
            size: 36804870,
            sha256: "0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8",
        },
    },
    Pack {
        languages: &["tk"],
        file: Asset {
            name: "tk.tzf.gz",
            size: 36778359,
            sha256: "17c8a03f92f6a80f3d20536fea81b685b8fe801f7b2226c767cf0f27fb27c967",
        },
    },
    Pack {
        languages: &["tr", "az"],
        file: Asset {
            name: "tr-az.tzf.gz",
            size: 31313496,
            sha256: "8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78",
        },
    },
    Pack {
        languages: &["tt", "ba"],
        file: Asset {
            name: "tt-ba.tzf.gz",
            size: 37754681,
            sha256: "3417ec872ce7cd9fff0935534a01d788d05b66d5c3e1b6c84f2b46d020442052",
        },
    },
    Pack {
        languages: &["uz"],
        file: Asset {
            name: "uz.tzf.gz",
            size: 34192838,
            sha256: "28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546",
        },
    },
    Pack {
        languages: &["vi"],
        file: Asset {
            name: "vi.tzf.gz",
            size: 36794068,
            sha256: "57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe",
        },
    },
    Pack {
        languages: &["yue"],
        file: Asset {
            name: "yue.tzf.gz",
            size: 39728127,
            sha256: "8e7cce5aed5c546930259bb7f0eb5073b72194c2a403775b5b30e00c32fec29e",
        },
    },
    Pack {
        languages: &["zh"],
        file: Asset {
            name: "zh.tzf.gz",
            size: 37248428,
            sha256: "533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59",
        },
    },
];
