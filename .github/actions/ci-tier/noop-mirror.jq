# The noop gate mirror's decision (noop-mirror.sh). Input: this workflow's other pull_request runs on
# the head commit, each `{id, status, run_started_at, jobs: [{name, status, conclusion}]}`. Args: $gate
# (the gate job's name) and $detect (the detection job's name, skipped only in a noop run). Prints
# `success`, or why the mirror fails.
#
# A noop run's own gate is no evidence, so only real runs count. A real run still open reports its own
# gate later and may fail it, so any open one fails the mirror rather than copy an earlier pass. A run
# whose detection job is not listed counts as real.
def real: [.jobs[] | select(.name == $detect)] | (length == 0 or .[0].conclusion != "skipped");
[.[] | select(real)] as $real
| if ($real | length) == 0 then "no real run on this commit"
  elif any($real[]; .status != "completed") then
    "real run \([$real[] | select(.status != "completed") | .id] | join(", ")) is still open"
  else
    ($real | sort_by(.run_started_at, .id) | last) as $run
    | ([$run.jobs[] | select(.name == $gate) | .conclusion] | first // "missing") as $conclusion
    | if $conclusion == "success" then "success"
      else "the newest real run \($run.id) has gate \($conclusion)" end
  end
