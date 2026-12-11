# Writes a JUnit report ($1) for the spec files given, or all of them: a line "pass: name" or "fail: name" is a test.
out=$1
shift
[ $# -gt 0 ] || set -- spec/*_spec.txt
{
  echo '<testsuites>'
  for f; do
    echo "<testsuite name=\"$f\" file=\"$f\">"
    grep -n '' "$f" | while IFS=: read -r line status name; do
      name=${name# }
      if [ "$status" = fail ]; then
        echo "<testcase name=\"$name\" file=\"$f\" line=\"$line\"><failure message=\"expected\">$f:$line</failure></testcase>"
      else
        echo "<testcase name=\"$name\" file=\"$f\" line=\"$line\"/>"
      fi
    done
    echo '</testsuite>'
  done
  echo '</testsuites>'
} >"$out"
grep -q '<failure' "$out" && exit 1
exit 0
