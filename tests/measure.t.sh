# Tests for the bash `jig measure` that its TypeScript port's parity check
# (tests/parity-doctor-measure-ts.t.sh) does not replay: a pure helper called
# directly, with no `jig measure` call to record.
# shellcheck shell=bash

# Call a pure helper directly, the way tests/housekeeping.t.sh calls
# housekeeping_decide: no repository, no workspace, no fixture.
m_floor_days() {
  bash -c '
    set -eu
    JIG_LIB="$JIG_HOME/scripts/lib"
    . "$JIG_LIB/version.sh"; . "$JIG_LIB/common.sh"; . "$JIG_LIB/config.sh"
    . "$JIG_LIB/measure.sh"
    _measure_floor_days "$@"
  ' _ "$@"
}

test_measure_floors_days_towards_minus_infinity() {
  # Shell division truncates towards zero, so a tip older than its own fork
  # point would come back as 0d and read as "finished the same day".
  assert_eq "0" "$(m_floor_days 0)"
  assert_eq "0" "$(m_floor_days 86399)"
  assert_eq "1" "$(m_floor_days 86400)"
  assert_eq "2" "$(m_floor_days 200000)"
  assert_eq "-1" "$(m_floor_days -1)"
  assert_eq "-1" "$(m_floor_days -86400)"
  assert_eq "-2" "$(m_floor_days -86401)"
}
