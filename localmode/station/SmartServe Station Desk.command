#!/bin/bash
# Smart Serve - Station Desk (Mac), for the laptops of Station 2, 3 and 4. Nothing to install except Google Chrome.
# First time: it asks which printer is the KOT printer, and whether a second USB printer is connected.
# After that a double-click opens the same windows again. KOTs print without a print dialog.
printf '\033]0;Smart Serve - Station Desk\007'
BASE="$HOME/Library/Application Support/SmartServe"
FILE="$BASE/station-desk.txt"
SERVER="http://192.168.10.100:8080"; MAIN=""; MORE=""
if [ -f "$FILE" ]; then { read -r SERVER; read -r MAIN; read -r MORE; } < "$FILE"; fi
APP="${SS_BROWSER:-}"
for a in "/Applications/Google Chrome.app" "$HOME/Applications/Google Chrome.app" "/Applications/Microsoft Edge.app"; do
  [ -z "$APP" ] && [ -d "$a" ] && APP="$a"
done
if [ -z "$APP" ]; then echo "Google Chrome was not found on this Mac. Install Chrome, then open this file again."; read -r -p "Press Enter to close..."; exit 1; fi

open_window() { # path, folder, printer, size
  local pref="$2/Default/Preferences"
  if [ ! -f "$pref" ]; then
    mkdir -p "$2/Default"
    printf '{"printing":{"print_preview_sticky_settings":{"appState":"{\\"version\\":2,\\"recentDestinations\\":[{\\"id\\":\\"%s\\",\\"origin\\":\\"local\\",\\"account\\":\\"\\",\\"capabilities\\":null,\\"displayName\\":\\"%s\\",\\"extensionId\\":\\"\\",\\"extensionName\\":\\"\\"}]}"}}}' "$3" "$3" > "$pref"
  fi
  open -n -a "$APP" --args "--user-data-dir=$2" --kiosk-printing --disable-popup-blocking --autoplay-policy=no-user-gesture-required \
    --no-first-run --no-default-browser-check --hide-crash-restore-bubble --disable-background-timer-throttling \
    --disable-backgrounding-occluded-windows --disable-renderer-backgrounding "$4" "--app=$SERVER$1"
}

until curl -s -m 4 -o /dev/null "$SERVER/supervisor"; do
  echo
  echo "The Station 1 laptop does not answer at $SERVER"
  echo "Is this Mac on the event Wi-Fi, and is \"3 Start Local Server\" running on the Station 1 laptop?"
  read -r -p "Press Enter to try again, or type the address shown on the Station 1 laptop (for example 192.168.10.100): " a || exit 1
  if [ -n "$a" ]; then
    case "$a" in http*) ;; *) a="http://$a" ;; esac
    a="${a%/}"; a="${a%/supervisor}"
    case "${a#http*://}" in *:*) ;; *) a="$a:8080" ;; esac
    SERVER="$a"
  fi
done

NAMES=()
while IFS= read -r n; do [ -n "$n" ] && NAMES+=("$n"); done < <(LC_ALL=C lpstat -v 2>/dev/null | sed -n 's/^device for \([^:]*\):.*/\1/p')
has() { local x; for x in "${NAMES[@]}"; do [ "$x" = "$1" ] && return 0; done; return 1; }
ASK=1
if [ -n "$MAIN" ] && has "$MAIN"; then
  echo; echo "KOT printer:        $MAIN"
  for m in $MORE; do echo "Second USB printer: $m"; done
  read -r -p "Press Enter to open, or type C to change the printers: " a
  case "$a" in [cC]*) ;; *) ASK=0 ;; esac
fi
if [ $ASK = 1 ]; then
  if [ ${#NAMES[@]} = 0 ]; then echo "This Mac has no printer yet. Add the KOT printer in System Settings > Printers & Scanners, then open this file again."; read -r -p "Press Enter to close..."; exit 1; fi
  echo; echo "Printers on this Mac:"
  i=1; for n in "${NAMES[@]}"; do echo "  $i  $n"; i=$((i+1)); done
  MAIN=""
  while [ -z "$MAIN" ]; do
    read -r -p "Number of the KOT printer: " a || exit 1
    if [[ "$a" =~ ^[0-9]+$ ]] && [ "$a" -ge 1 ] && [ "$a" -le ${#NAMES[@]} ]; then MAIN="${NAMES[$((a-1))]}"; fi
  done
  MORE=""
  read -r -p "A second (third) USB KOT printer on this Mac? Its number, or Enter for none: " a
  for x in ${a//,/ }; do
    if [[ "$x" =~ ^[0-9]+$ ]] && [ "$x" -ge 1 ] && [ "$x" -le ${#NAMES[@]} ] && [ "${NAMES[$((x-1))]}" != "$MAIN" ]; then MORE="$MORE ${NAMES[$((x-1))]}"; fi
  done
  MORE="${MORE# }"
fi
mkdir -p "$BASE"; printf '%s\n%s\n%s\n' "$SERVER" "$MAIN" "$MORE" > "$FILE"
open_window "/supervisor" "$BASE/Station Desk $MAIN" "$MAIN" "--start-maximized"
# every USB printer in a window of its own, the KOT printer too: the desk is never covered while a slip prints
for m in $MAIN $MORE; do sleep 2; open_window "/printer?on=$m" "$BASE/Printer $m" "$m" "--window-size=620,560"; done
echo
echo "Opened. In the desk window: sign in, Live Orders, tap this station, then \"Print Station ... on this laptop\"."
echo "In each small window: tap which KOT printer it is, then Test print. Keep it open (it may stay behind the desk)."
exit 0
