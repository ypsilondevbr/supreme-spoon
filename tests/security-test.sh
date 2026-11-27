#!/bin/bash
# Suíte de segurança: cada bloco TENTA EXPLORAR uma falha concreta e falha o
# teste se conseguir. Rodar com o servidor de pé:
#     DATA_DIR=$(mktemp -d) PORT=8931 node server.js &
#     bash tests/security-test.sh 8931
# Sai com código 1 se qualquer verificação encontrar brecha.
PORT=${1:-8910}
U="http://localhost:$PORT"
J='Content-Type: application/json'
FALHAS=0
pass() { echo "  SEGURO   $1"; }
fail() { echo "  FALHA    $1"; FALHAS=$((FALHAS+1)); }

tok() { curl -s -X POST $U/api/login -H "$J" -d "{\"user\":\"$1\",\"pass\":\"$2\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))'; }

AD=$(tok admin mota7)
IG=$(tok igor sigma123)
TA=$(tok tants tants1010)
A="Authorization: Bearer $AD"; I="Authorization: Bearer $IG"; T="Authorization: Bearer $TA"

echo "== 1. IDOR: um jogador alcança a mesa de outro =="
VIC=$(curl -s -X POST $U/api/sessions -H "$I" -H "$J" -d '{"label":"Mesa do Igor"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
curl -s -X POST $U/api/sessions/$VIC/sequence -H "$I" -H "$J" -d '{"text":"B P B B P P B T B B"}' -o /dev/null

C=$(curl -s -o /dev/null -w '%{http_code}' -H "$T" $U/api/sessions/$VIC)
[ "$C" = "403" ] && pass "ler mesa alheia bloqueado" || fail "tants LEU a mesa do igor (HTTP $C)"

C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$T" -H "$J" -d '{"result":"B"}' $U/api/sessions/$VIC/hand)
[ "$C" = "403" ] && pass "escrever em mesa alheia bloqueado" || fail "tants ESCREVEU na mesa do igor (HTTP $C)"

C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$T" $U/api/sessions/$VIC/clear)
N=$(curl -s -H "$I" $U/api/sessions/$VIC | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("session",{}).get("hands","?"))' 2>/dev/null)
[ "$C" = "403" ] && pass "apagar mesa alheia bloqueado" || fail "tants APAGOU a mesa do igor (HTTP $C, restaram $N mãos)"

C=$(curl -s -o /dev/null -w '%{http_code}' -H "$T" $U/api/sessions/$VIC/report)
[ "$C" = "403" ] && pass "relatório alheio bloqueado" || fail "tants baixou o RELATÓRIO do igor (HTTP $C)"

echo "== 2. Renomear e apagar mesa alheia =="
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$T" -H "$J" -d '{"label":"hack"}' $U/api/sessions/$VIC/rename)
[ "$C" = "403" ] && pass "renomear mesa alheia bloqueado" || fail "tants RENOMEOU a mesa do igor (HTTP $C)"
C=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE -H "$T" $U/api/sessions/$VIC)
[ "$C" = "403" ] && pass "apagar de vez mesa alheia bloqueado" || fail "tants APAGOU DE VEZ a mesa do igor (HTTP $C)"
L=$(curl -s -H "$T" $U/api/sessions | python3 -c 'import sys,json;print(sum(1 for s in json.load(sys.stdin)["sessions"] if s["label"]=="Mesa do Igor"))')
[ "$L" = "0" ] && pass "lista de mesas mostra só as próprias" || fail "tants VÊ a mesa do igor na lista"

C=$(curl -s -o /dev/null -w '%{http_code}' -H "$T" $U/api/admin/ingest)
[ "$C" = "403" ] && pass "jogador não vê a administração da coleta" || fail "tants abriu /api/admin/ingest (HTTP $C)"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$J" -d '{"round_id":"x","result":"B"}' $U/api/ingest/hand)
[ "$C" = "401" ] || [ "$C" = "503" ] && pass "ingestão sem chave recusada ($C)" || fail "ingestão aceitou sem X-Ingest-Key (HTTP $C)"
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$T" -H "$J" -d '{"round_id":"x","result":"B"}' $U/api/ingest/hand)
[ "$C" = "401" ] || [ "$C" = "503" ] && pass "token de usuário não serve para a ingestão" || fail "token de usuário entrou na ingestão (HTTP $C)"
C=$(curl -s -o /dev/null -w '%{http_code}' "$U/api/sessions/$VIC/stream?t=$TA")
[ "$C" = "403" ] && pass "stream de mesa alheia bloqueado" || fail "tants abriu o STREAM da mesa do igor (HTTP $C)"

echo "== 3. Travessia de caminho =="
for P in "/../src/db.js" "/..%2fsrc%2fauth.js" "/assets/../../src/auth.js" "/../server.js" "/%2e%2e/%2e%2e/etc/passwd" "/../../../../etc/passwd"; do
  B=$(curl -s "$U$P" | head -c 60)
  echo "$B" | grep -qi "SESSION_SECRET\|ACCOUNT_TABLE\|root:x:\|module.exports" && fail "vazou conteúdo em $P" || true
done
pass "nenhuma travessia de caminho vazou arquivo do servidor"

echo "== 4. Força bruta no login =="
CODES=""
for i in $(seq 1 14); do
  CODES="$CODES$(curl -s -o /dev/null -w '%{http_code} ' -X POST $U/api/login -H "$J" -d '{"user":"admin","pass":"errada"}')"
done
echo "$CODES" | grep -q "429" && pass "login trava após tentativas repetidas" || fail "14 tentativas de senha sem nenhum bloqueio ($CODES)"

echo "== 5. Cabeçalhos de segurança =="
H=$(curl -s -D - -o /dev/null $U/index.html)
echo "$H" | grep -qi "content-security-policy" && pass "CSP presente" || fail "sem Content-Security-Policy"
echo "$H" | grep -qi "x-content-type-options" && pass "nosniff presente" || fail "sem X-Content-Type-Options"
echo "$H" | grep -qi "x-frame-options\|frame-ancestors" && pass "proteção contra enquadramento" || fail "sem proteção contra clickjacking"

echo "== 6. Limites de entrada =="
BIG=$(python3 -c 'print("x"*5000)')
C=$(curl -s -o /dev/null -w '%{http_code}' -X POST $U/api/sessions -H "$I" -H "$J" -d "{\"label\":\"$BIG\"}")
L=$(curl -s -X POST $U/api/sessions -H "$I" -H "$J" -d "{\"label\":\"$BIG\"}" | python3 -c 'import sys,json,urllib.request;print("")' 2>/dev/null)
SZ=$(curl -s -X POST $U/api/sessions -H "$I" -H "$J" -d "{\"label\":\"$BIG\"}" | wc -c)
NEW=$(curl -s -X POST $U/api/sessions -H "$I" -H "$J" -d "{\"label\":\"$BIG\"}" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("id",""))')
LBL=$(curl -s -H "$I" $U/api/sessions/$NEW | python3 -c 'import sys,json;print(len(json.load(sys.stdin)["session"]["label"]))' 2>/dev/null)
[ -n "$LBL" ] && [ "$LBL" -le 60 ] && pass "nome da mesa limitado a $LBL caracteres" || fail "nome da mesa aceitou $LBL caracteres"

echo "== 7. Vitrine ao vivo: só para assistir =="
LIVE=$(curl -s -H "$T" $U/api/live/$VIC)
echo "$LIVE" | grep -q '"hands"' && pass "espectador vê os resultados já saídos" || fail "espectador não consegue nem assistir"
echo "$LIVE" | grep -qi '"pending"\|"reason"\|"contrib"\|"mind"\|"classic"' \
  && fail "a vitrine ENTREGOU a recomendação da próxima mão da mesa alheia" \
  || pass "a recomendação da próxima mão não sai da mesa do dono"
echo "$LIVE" | grep -q '"score"' && pass "espectador vê o placar de acertos e erros" || fail "placar não aparece"

for M in POST PUT DELETE PATCH; do
  C=$(curl -s -o /dev/null -w '%{http_code}' -X $M -H "$T" -H "$J" -d '{"result":"B"}' $U/api/live/$VIC)
  [ "$C" = "404" ] || [ "$C" = "405" ] && true || fail "vitrine aceitou $M (HTTP $C)"
done
pass "vitrine não aceita nenhum método de escrita"

C=$(curl -s -o /dev/null -w '%{http_code}' -H "$T" $U/api/live/nao-existe)
[ "$C" = "404" ] && pass "id inventado não abre mesa nenhuma" || fail "id inventado respondeu $C"

HID=$(curl -s -X POST $U/api/sessions -H "$I" -H "$J" -d '{"label":"Mesa Nunca Jogada"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["id"])')
C=$(curl -s -o /dev/null -w '%{http_code}' -H "$T" $U/api/live/$HID)
[ "$C" = "404" ] && pass "mesa fora da lista de presença fica invisível" || fail "mesa não compartilhada foi exposta (HTTP $C)"

echo "== 8. Token forjado / adulterado =="
C=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer YWRtaW4uOTk5OTk5OTk5OTk5OS5mYWtlc2ln" $U/api/profile)
[ "$C" = "401" ] && pass "token forjado recusado" || fail "token forjado aceito (HTTP $C)"
C=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $IG" $U/api/admin/overview)
[ "$C" = "403" ] && pass "jogador não alcança administração" || fail "jogador alcançou administração (HTTP $C)"

echo ""
if [ "$FALHAS" -eq 0 ]; then
  echo "Nenhuma brecha encontrada."
  exit 0
else
  echo "$FALHAS brecha(s) encontrada(s)."
  exit 1
fi
