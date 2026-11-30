//! Pasted or seeded markdown is untrusted: a pathological text must plan in
//! bounded time and stack, never hang the main thread or abort the process.
//! A `*_plan_in_linear_time` case asserts that doubling the input at most
//! about doubles the planning time, so a quadratic pass fails it on any
//! machine, loaded or not.

use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};

use memry_core::crdt::markdown_seed::{SeedPlan, plan};

/// The stack a default test thread (and an iOS secondary thread) gets.
const STACK: usize = 2 << 20;

/// `plan(markdown)` on a 2 MB stack, with how long it took. A hang fails on
/// the channel timeout, a stack overflow aborts the test process.
fn planned(markdown: String) -> (SeedPlan, Duration) {
    let (send, receive) = mpsc::channel();
    std::thread::Builder::new()
        .stack_size(STACK)
        .spawn(move || {
            let started = Instant::now();
            let plan = plan(&markdown);
            let _ = send.send((plan, started.elapsed()));
        })
        .expect("spawn");
    receive
        .recv_timeout(Duration::from_secs(60))
        .expect("plan() did not finish in 60 s")
}

fn within(label: &str, markdown: String, limit: Duration) -> SeedPlan {
    let size = markdown.len();
    let (plan, elapsed) = planned(markdown);
    eprintln!("{label}: {size} bytes in {elapsed:?}");
    // timing-bound: a complexity watchdog, as #5914 marked the seed's twin. The linear plan
    // takes milliseconds in a debug build, and the quadratic or exponential pass it guards
    // against takes seconds.
    assert!(
        elapsed < limit,
        "{label}: {size} bytes took {elapsed:?}, over {limit:?}"
    );
    plan
}

const BOUND: Duration = Duration::from_millis(200);

/// Planning runs per size; the fastest of each counts, which drops the time a
/// loaded runner stole from a run.
const RUNS: usize = 5;

/// One timing at a time: the tests of this file run in parallel, and a sibling
/// planning beside a run slows it by more than the 1.5x margin below.
static TIMING: Mutex<()> = Mutex::new(());

/// Plans `input(size)` and `input(2 * size)` `RUNS` times each, interleaved, and
/// asserts the fastest plan of the doubled input took under 3x the fastest of
/// the single one: a linear pass takes ~2x, a quadratic one ~4x. A ratio of
/// two times on one machine holds on a loaded runner, where an absolute bound
/// does not. Returns the plan of the single input.
fn plans_in_linear_time(label: &str, size: usize, input: impl Fn(usize) -> String) -> SeedPlan {
    let (single, double) = (input(size), input(2 * size));
    let (bytes, doubled_bytes) = (single.len(), double.len());
    let (mut fastest_single, mut fastest_double) = (Duration::MAX, Duration::MAX);
    let mut single_plan = None;
    // A failed sibling poisons the lock; the guard holds no state to distrust.
    let _alone = TIMING.lock().unwrap_or_else(|poison| poison.into_inner());
    for _ in 0..RUNS {
        let (plan, elapsed) = planned(single.clone());
        fastest_single = fastest_single.min(elapsed);
        single_plan = Some(plan);
        fastest_double = fastest_double.min(planned(double.clone()).1);
    }
    eprintln!(
        "{label}: {bytes} bytes in {fastest_single:?}, {doubled_bytes} bytes in {fastest_double:?}"
    );
    assert!(
        fastest_double < fastest_single * 3,
        "{label}: {doubled_bytes} bytes took {fastest_double:?}, 3x or more the \
         {fastest_single:?} of {bytes} bytes: planning is not linear"
    );
    single_plan.expect("RUNS > 0")
}

#[test]
fn a_comment_marker_before_a_long_quote_chain_plans_fast() {
    within(
        "%% then > chain",
        format!("%%\n{}x", "> ".repeat(20)),
        BOUND,
    );
}

#[test]
fn a_long_table_plans_in_linear_time() {
    let plan = plans_in_linear_time("table rows", 3000, |rows| {
        format!("| a | b |\n|---|---|\n{}", "| 1 | 2 |\n".repeat(rows))
    });
    assert_eq!(plan.blocks.len(), 1);
}

#[test]
fn a_long_run_of_indented_lines_plans_in_linear_time() {
    for (label, head) in [("paragraph", "x\n"), ("list item", "- a\n")] {
        let plan = plans_in_linear_time(label, 3000, |lines| {
            format!("{head}{}", "  y\n".repeat(lines))
        });
        assert_eq!(plan.blocks.len(), 1, "{label}");
    }
    plans_in_linear_time("trailing backslashes", 3000, |lines| {
        format!("a{}", " \\\n".repeat(lines))
    });
}

/// Backtick runs of length 1, 2, 3, ...: no run has a partner of its length,
/// so each scans to the end of the text for one. `bytes` sizes the text: runs
/// up to length n take about n²/2 bytes.
fn unmatched_runs(bytes: usize) -> String {
    (1..=(2 * bytes).isqrt())
        .map(|n| format!("{} a ", "`".repeat(n)))
        .collect()
}

/// Bytes of [`unmatched_runs`] in runs of up to 250 backticks.
const UNMATCHED_RUNS: usize = 250 * 250 / 2;

#[test]
fn unmatched_backtick_runs_in_a_paragraph_plan_in_linear_time() {
    plans_in_linear_time("runs in a paragraph", UNMATCHED_RUNS, unmatched_runs);
}

#[test]
fn unmatched_backtick_runs_on_a_pipe_line_plan_in_linear_time() {
    plans_in_linear_time("runs on a pipe line", UNMATCHED_RUNS, |bytes| {
        format!("a | {}", unmatched_runs(bytes))
    });
}

#[test]
fn unmatched_backtick_runs_in_a_table_cell_plan_in_linear_time() {
    let plan = plans_in_linear_time("runs in a table cell", UNMATCHED_RUNS, |bytes| {
        format!("| h |\n|---|\n| {} |", unmatched_runs(bytes))
    });
    assert_eq!(plan.blocks.len(), 1);
}

#[test]
fn unmatched_backtick_runs_beside_a_comment_plan_in_linear_time() {
    plans_in_linear_time("runs beside a comment", UNMATCHED_RUNS, |bytes| {
        format!("%% x %% {}", unmatched_runs(bytes))
    });
}

#[test]
fn one_long_backtick_run_plans_in_linear_time() {
    plans_in_linear_time("one run", 8000, |n| format!("a{}", "`".repeat(n)));
}

#[test]
fn adjacent_html_comments_on_one_line_plan_in_linear_time() {
    plans_in_linear_time("html comments", 4000, |n| "<!-- a -->".repeat(n));
    plans_in_linear_time("html comments, spaced", 4000, |n| "<!-- a --> ".repeat(n));
}

#[test]
fn adjacent_percent_comments_beside_code_spans_plan_in_linear_time() {
    plans_in_linear_time("%% comments", 8000, |n| "%% a %%".repeat(n));
    plans_in_linear_time("%% comments, code spans", 4000, |n| "`a`%% a %%".repeat(n));
}

#[test]
fn many_comments_in_a_table_row_plan_in_linear_time() {
    plans_in_linear_time("comments in a table row", 4000, |n| {
        format!("| {} |", "<!-- a --> ".repeat(n))
    });
}

#[test]
fn many_unclosed_html_comments_before_a_fence_plan_in_linear_time() {
    plans_in_linear_time("unclosed comments, then a fence", 4000, |n| {
        format!("{}```\n", "x <!--\n".repeat(n))
    });
}

#[test]
fn a_list_item_of_many_hard_breaks_plans_in_linear_time() {
    plans_in_linear_time("hard breaks in a list item", 2000, |n| {
        format!("- a  \n{}", "b  \n".repeat(n))
    });
}

#[test]
fn a_list_item_whose_link_text_spans_many_lines_plans_in_linear_time() {
    plans_in_linear_time("link text over many lines", 2000, |n| {
        format!("- [a\n{}c](u)", "b\n".repeat(n))
    });
}

/// A recursive pass over nested input must stop at a depth the stack holds.
/// `planned` runs on 2 MB, and a stack overflow aborts the whole process.
#[test]
fn deeply_nested_links_plan_without_overflowing_the_stack() {
    let text = format!("{}{}", "[a".repeat(3500), "](u)".repeat(3500));
    let plan = within("nested links", text, Duration::from_secs(5));
    assert_eq!(plan.blocks.len(), 1);
}

#[test]
fn deeply_nested_toggles_plan_without_overflowing_the_stack() {
    let open = "<details data-memry-toggle>\n<summary>s</summary>\n".repeat(3000);
    let text = format!("{open}x\n{}", "</details>\n".repeat(3000));
    within("nested toggles", text, Duration::from_secs(5));
}

#[test]
fn deeply_nested_lists_plan_without_overflowing_the_stack() {
    let text: String = (0..600)
        .map(|i| format!("{}- a\n", "  ".repeat(i)))
        .collect();
    within("nested lists", text, Duration::from_secs(30));
}
