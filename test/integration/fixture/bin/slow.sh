# Passes at once, or with the file "slow.flag" sleeps until stopped, after writing its pid to "slow.pid".
if [ -f slow.flag ]; then
  echo $$ >slow.pid
  sleep 60
fi
echo '<testsuite name="slow/c_spec.txt"><testcase name="waits" file="slow/c_spec.txt" line="1"/></testsuite>' >"$1"
