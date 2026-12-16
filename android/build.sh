#!/bin/zsh
# Build one DineVerse Play Store app: build.sh customer|business|rider
SDK=/opt/homebrew/share/android-commandlinetools
export JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home
export PATH=$JAVA_HOME/bin:$PATH ANDROID_HOME=$SDK
export JAVA_TOOL_OPTIONS="-Djava.net.preferIPv4Stack=true"
export GRADLE_OPTS="-Djava.net.preferIPv4Stack=true"
PW=$(cat ~/dineverse-android/keys/keystore-password.txt)
export BUBBLEWRAP_KEYSTORE_PASSWORD="$PW" BUBBLEWRAP_KEY_PASSWORD="$PW"
cd ~/dineverse-android/$1 || exit 1
rm -f app-release-*(N)
(printf 'n\n'; sleep 1200) | ~/dineverse-android/tools/node_modules/.bin/bubblewrap build --skipPwaValidation > build.log 2>&1 &
BPID=$!
for i in $(seq 1 240); do
  sleep 5
  ls | grep -qE 'app-release-bundle\.aab$' && ls | grep -qE 'app-release-signed\.apk$' && break
  grep -qE "ERROR" build.log && break
done
sleep 3; pkill -P $BPID sleep 2>/dev/null
grep -E "ERROR|error:" build.log | head -5
echo "$1: $(ls | grep -E '\.(aab|apk)$' | tr '\n' ' ')"
