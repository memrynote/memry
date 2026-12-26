use super::*;

const TITLES: [&str; 15] = [
    "Password list",
    "Meeting notes personal",
    "Şifre notları",
    "Grocery",
    "Rotate credentials",
    "Café résumé",
    "Passport renewal",
    "Weekly meeting agenda",
    "passwords",
    "Notes on Pass Word",
    "Personal assistant swords overview",
    "PassWordManager",
    "naïve café notes",
    "Kişisel şifreler",
    "",
];

/// Desktop's answers: fuzzysort 3.1.0's `go(query, TITLES.map(t => ({title: t})),
/// {key: 'title', threshold: 0.3, limit: 20})`, title and `score` pasted
/// from `/tmp/ship-epic-4314/4319/fixture.cjs`.
const DESKTOP: [(&str, &[(&str, f64)]); 14] = [
    (
        "pasword",
        &[
            ("PassWordManager", 0.7398571145107795),
            ("Notes on Pass Word", 0.684557999428046),
            ("Personal assistant swords overview", 0.6359934333110061),
            ("passwords", 0.3525520327014226),
            ("Password list", 0.35254116555072385),
        ],
    ),
    ("passwrod", &[]),
    (
        "meetng",
        &[
            ("Meeting notes personal", 0.3498827007576675),
            ("Weekly meeting agenda", 0.32047904561039625),
        ],
    ),
    ("creds", &[("Rotate credentials", 0.309671712178955)]),
    (
        "şifr",
        &[
            ("Şifre notları", 0.8584434212346949),
            ("Kişisel şifreler", 0.8388595946971493),
        ],
    ),
    ("cafe resume", &[("Café résumé", 1.0)]),
    (
        "meeting notes",
        &[("Meeting notes personal", 0.8586661898520123)],
    ),
    (
        "pass",
        &[
            ("passwords", 0.8948476302878543),
            ("Password list", 0.8584434212346949),
            ("PassWordManager", 0.8451952462509957),
            ("Passport renewal", 0.8393540150190916),
            ("Notes on Pass Word", 0.8283411858958392),
            ("Personal assistant swords overview", 0.6799777018068718),
        ],
    ),
    (
        "word list",
        &[
            ("Password list", 0.7050801695634273),
            ("Personal assistant swords overview", 0.3422393509558359),
        ],
    ),
    (
        "notes",
        &[
            ("naïve café notes", 0.8448943332683237),
            ("Notes on Pass Word", 0.8340700581624063),
            ("Meeting notes personal", 0.815500039125134),
        ],
    ),
    // "Personal assistant swords overview" scores 0.2747 here, under the
    // threshold.
    ("naive", &[("naïve café notes", 0.8453272712812543)]),
    (
        "sifre",
        &[
            ("Şifre notları", 0.8661785547133217),
            ("Kişisel şifreler", 0.8450979685513827),
        ],
    ),
    (
        "p",
        &[
            ("passwords", 0.8199483535594311),
            ("Password list", 0.7916697313914934),
            ("PassWordManager", 0.780812663853934),
            ("Passport renewal", 0.7759433138095349),
            ("Personal assistant swords overview", 0.7203328365130806),
            ("Notes on Pass Word", 0.7199092882726241),
            ("Meeting notes personal", 0.6785949297674901),
        ],
    ),
    ("   ", &[]),
];

#[test]
fn every_query_ranks_the_titles_desktop_ranks_with_its_scores() {
    for (query, expected) in DESKTOP {
        let ranked = rank(query, TITLES, 20);
        let titles: Vec<&str> = ranked.iter().map(|&(at, _)| TITLES[at]).collect();
        let wanted: Vec<&str> = expected.iter().map(|&(title, _)| title).collect();
        assert_eq!(titles, wanted, "{query:?}");
        for (&(_, score), &(title, desktop)) in ranked.iter().zip(expected) {
            assert!(
                (score - desktop).abs() < 1e-9,
                "{query:?} {title}: {score} vs desktop {desktop}"
            );
        }
    }
}

#[test]
fn the_limit_keeps_the_best() {
    let ranked = rank("pass", TITLES, 2);
    let titles: Vec<&str> = ranked.iter().map(|&(at, _)| TITLES[at]).collect();
    assert_eq!(titles, ["passwords", "Password list"]);
}
