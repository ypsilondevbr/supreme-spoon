# Plano: o bot aprender com os padrões (sem pesar no banco)

## 0. O ponto de partida honesto

"Acertar todas" não existe em baccarat. Num sapato de 8 baralhos embaralhado de verdade, o próximo resultado
depende das cartas que restam, não da sequência que saiu. Então "aprender padrões" tem de significar duas
coisas bem definidas:

1. **Descobrir se ESTA mesa foge do acaso** (viés, ritmo) e cobrar prova estatística antes de usar. O bot
   já faz isso por mesa (Mente + Leitor). O passo novo é fazer isso entre mesas e ao longo do tempo, sem
   se enganar.
2. **Usar as cartas**, que agora chegam pela coleta. Esta é a única fonte de vantagem real e mensurável
   em baccarat: a composição do que sobrou no sapato muda, de leve, a chance das próximas mãos.

Tudo o que não passar nos testes da seção 3 fica em modo sombra (calcula e registra, mas não mexe no sinal).

## 1. O que já existe e fica como está

- `src/bot/reference.js`: as regras do jogo (100 mi de mãos simuladas). Nunca aprende, é a âncora.
- `src/bot/mind.js`: 9 especialistas que aprendem dentro da mesa e esquecem aos poucos.
- `src/bot/reader.js`: teste de viés e ritmo (z ≥ 2).
- `hands`: fonte da verdade, agora com cartas, totais e `round_id`.

## 2. Arquitetura do aprendizado

### 2.1 Contadores compactos, não padrões por mão

O erro clássico (e o que a v3 fazia) é gravar cada padrão visto em cada mão. Isso cresce sem limite e mistura
ruído com sinal. O certo é guardar **estatística suficiente**: para cada "situação", quantas vezes veio B, P e T
depois. Uma tabela só:

```sql
CREATE TABLE learn_counts (
  family TEXT NOT NULL,        -- 'seq4', 'state', 'comp' ...
  key    TEXT NOT NULL,        -- 'BPBB', 'surf_B_4', 'hi:+3' ...
  n_b INTEGER NOT NULL DEFAULT 0,
  n_p INTEGER NOT NULL DEFAULT 0,
  n_t INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT,
  PRIMARY KEY (family, key)
) WITHOUT ROWID;
```

Tamanho máximo, independente de quantas mãos entrarem:

| Família | Chaves | O que mede |
|---|---|---|
| `seq1`…`seq6` | 2+4+…+64 = 126 | o que veio depois das últimas k mãos (só B/P) |
| `state` | 36 | situações da mesa (surf, xadrez, duplas…) |
| `comp` | ~200 | faixas de composição do sapato restante (seção 2.3) |
| `phase` | 8 | início/meio/fim do sapato |

Menos de 400 linhas, menos de 50 KB. Atualização: um `UPSERT` por família a cada mão, dentro da mesma
transação de `applyNewHand`. O custo por mão é desprezível.

Só entram mãos **reais e vigentes** (`learned = 1`, `status = 'completed'`, vindas da coleta ou de mesa
não marcada pelo anti-cheat). Os padrões antigos, registrados à mão, não entram (como você pediu na v4).

### 2.2 Validação: cada padrão é uma hipótese

Um contador só vira "conhecimento" se passar por todos estes filtros:

1. **Amostra mínima**: 2.000 casos na chave.
2. **Teste fora da amostra (walk-forward)**: o padrão é medido nas mãos que chegaram DEPOIS de ele ter sido
   notado. O que só funciona no passado é descartado.
3. **Correção para muitos testes** (Benjamini–Hochberg, FDR 5%): com 400 chaves, umas 20 parecem "boas" por
   puro acaso. O filtro corta isso.
4. **Ganho que paga a casa**: a vantagem precisa passar de 1,06% (Banker) ou 1,24% (Player) depois do
   encolhimento rumo à referência. Abaixo disso, não vale apostar mesmo sendo real.

Quem passa vira o **10º especialista da Mente** ("Memória do site"), que entra com peso pequeno e só ganha peso
se acertar na mesa, como os outros. Quem para de passar (o padrão sumiu) é rebaixado de volta para sombra.

### 2.3 Cartas: a composição do sapato

Com as cartas de cada mão, o site sabe o que já saiu do sapato desde o embaralhamento. Daí dá para calcular a
chance **exata** de B, P e T na próxima mão: enumerar as cartas possíveis com a regra da terceira carta, pesando
pelo que resta. Com 10 classes de valor (A, 2…9, 10/figura) isso roda em milissegundos.

O que esperar, sem exagero:

- Em Banker/Player a vantagem por composição é quase sempre menor que a margem da casa. Às vezes, perto do
  fim do sapato, ela passa.
- No **Tie** (paga 8:1) a composição mexe mais. Há momentos raros, no fim do sapato, em que a chance passa
  dos 11,1% que o Tie precisa.
- Cartas queimadas e mãos perdidas pela coleta deixam o cálculo menos exato. O painel mostra quantas cartas
  foram vistas e quantas mãos ficaram sem cartas.

Isso precisa ser **medido no nosso simulador antes de virar sinal**: rodar 100 mil sapatos, aplicar a regra
"aposte quando a vantagem exata > X" e conferir se o retorno é positivo, quanto e com que frequência. Só então
liga.

### 2.4 Modo sombra (champion/challenger)

Toda novidade roda primeiro em sombra: o bot calcula a opinião dela em cada mão e grava numa coluna do
`signals_log` (`shadow_json`), sem mudar o sinal. A tela de administração compara campeão contra desafiante
nas mesmas mãos (acerto, retorno por aposta, Brier score, calibração por nível). O desafiante só assume se
ganhar com folga por 5.000 mãos.

## 3. Critérios para algo entrar no sinal

| Métrica | Exigência |
|---|---|
| Retorno por aposta, fora da amostra | > 0 com intervalo de 95% acima de zero |
| Brier score / log-loss | melhor que a referência sozinha |
| Calibração | "60%" precisa acertar entre 57% e 63% |
| Apostas por sapato em mesa honesta | não pode subir (exposição à margem) |
| Backtest (`npm run backtest`) | não piora em nenhum tipo de mesa |

## 4. Banco leve no Railway

- **Contadores**: menos de 50 KB, como visto acima.
- **Mãos**: uma mão com cartas ocupa ~200 bytes, então 1 milhão de mãos dá ~200 MB. Política proposta:
  - manter mãos brutas por 120 dias;
  - depois disso, gravar o sapato inteiro numa linha compacta (`shoe_archive`: sequência + cartas em texto,
    ~1,5 KB por sapato) e apagar as linhas individuais. Os contadores já guardaram o que interessa.
- **signals_log**: mesma política (resumo por sapato depois de 120 dias).
- **ingest_events**: manter 30 dias.
- Faxina semanal: `DELETE` em lote, `PRAGMA wal_checkpoint(TRUNCATE)` e `VACUUM` com o servidor calmo.
- Teto do volume: alarme no painel de administração quando o arquivo passar de 70% do volume.

## 5. Fases

| Fase | Entrega | Pronto quando |
|---|---|---|
| 1 | `learn_counts` + atualização em `applyNewHand` + reconstrução a partir de `hands` | testes provam que desfazer, corrigir e cancelar revertem o contador exato |
| 2 | Painel admin "Aprendizado": contadores, testes, FDR, quem está em sombra | dá para ver por que cada padrão passou ou não |
| 3 | Calculadora exata por composição + simulação de 100 mil sapatos | relatório de retorno por limiar (B, P, Tie) |
| 4 | Modo sombra no `signals_log` + comparação campeão × desafiante | 5.000 mãos reais em sombra |
| 5 | Promoção automática (10º especialista e/ou sinal de composição) | critérios da seção 3 cumpridos |
| 6 | Retenção e compactação | banco estável em tamanho por 30 dias |

## 6. O que NÃO fazer

- Não somar padrão de mesa nenhuma sem a validação da seção 2.2. Foi isso que viciou a v3 em Banker.
- Não apagar mão bruta antes de os contadores dela estarem confirmados.
- Não deixar um padrão aprendido passar por cima da referência sem o especialista ganhar peso na própria mesa.
- Não prometer taxa de acerto: o painel mostra o medido, inclusive quando é ruim.
