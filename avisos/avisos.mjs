// Robô de avisos do Nosso Dia: roda no GitHub Actions a cada ~10 minutos.
// Lê o Firestore com a conta de serviço (segredo FIREBASE_SA) e manda push para os celulares
// que ligaram os avisos. Não escreve nada pessoal no log (o repositório é público).
import admin from "firebase-admin";
import webpush from "web-push";
import { readFileSync } from "node:fs";

const SA = process.env.FIREBASE_SA;
if (!SA) { console.log("FIREBASE_SA ainda não configurado. Nada a fazer."); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(SA)) });
const db = admin.firestore();

// ---------- tempo em Brasília (UTC-3, sem horário de verão) ----------
const NOW = process.env.AGORA_TESTE ? Date.parse(process.env.AGORA_TESTE) : Date.now();
const agoraBR = new Date(NOW - 3 * 3600e3);
const pad = n => String(n).padStart(2, "0");
const isoBR = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const HOJE = isoBR(agoraBR);
const MIN = agoraBR.getUTCHours() * 60 + agoraBR.getUTCMinutes();
const minDe = s => { if (!s) return null; const [h, m] = String(s).split(":").map(Number); return isNaN(h) ? null : h * 60 + (m || 0); };
const addDias = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return isoBR(d); };
const diasAte = iso => Math.round((new Date(iso + "T12:00:00Z") - new Date(HOJE + "T12:00:00Z")) / 864e5);
const ymDe = iso => iso.slice(0, 7);
const addMeses = (ym, n) => { let [y, m] = ym.split("-").map(Number); m += n; while (m > 12) { m -= 12; y++ } while (m < 1) { m += 12; y-- } return `${y}-${pad(m)}`; };
const vencNoMes = (dia, ym) => { const [y, m] = ym.split("-").map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${ym}-${pad(Math.min(+dia || 1, last))}`; };
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const dataTxt = iso => { const d = new Date(iso + "T12:00:00Z"); return `${DIAS[d.getUTCDay()]}, ${d.getUTCDate()}/${pad(d.getUTCMonth() + 1)}`; };
const SILENCIO = MIN < 7 * 60 || MIN >= 22 * 60; // automáticos não saem de madrugada
const sorteia = arr => arr[Math.floor(Math.random() * arr.length)];

// ---------- dados ----------
const ler = async c => (await db.collection(c).get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
const [push, recados, eventos, cartoes, contas, psi, config, livros] = await Promise.all(["push", "recados", "eventos", "cartoes", "contas", "psi", "config", "livros"].map(ler));
// o mesmo celular cadastrado duas vezes: vale o cadastro mais recente
{ const porEnd = new Map(); for (const x of push) { const e = x.sub && x.sub.endpoint; if (!e) continue; const o = porEnd.get(e); if (!o || String(x.atualizado || "") > String(o.atualizado || "")) porEnd.set(e, x); }
  push.splice(0, push.length, ...porEnd.values()); }
const vapid = config.find(x => x.id === "vapid");
if (!vapid || !vapid.pub || !vapid.priv) { console.log("Ninguém ligou os avisos ainda."); process.exit(0); }
webpush.setVapidDetails("https://ruthpinheiro1703-pixel.github.io/nosso-dia/", vapid.pub, vapid.priv);

const log = db.collection("avisosLog");
let enviados = 0, falhas = 0, removidos = 0;
async function mandar(perfil, tipo, chave, payload) {
  const subs = push.filter(s => s.perfil === perfil && s.sub && s.sub.endpoint && (!s.prefs || s.prefs[tipo] !== false));
  if (!subs.length) return false;
  if (chave) { const ref = log.doc(chave); if ((await ref.get()).exists) return false; await ref.set({ quando: new Date().toISOString(), tipo }); }
  for (const s of subs) {
    try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: 3600 * 12, urgency: tipo === "recado" || tipo === "agenda" ? "high" : "normal" }); enviados++; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) { await db.collection("push").doc(s.id).delete(); removidos++; } else falhas++; }
  }
  return true;
}

// ---------- textos ----------
const BIBLIA = JSON.parse(readFileSync(new URL("./biblia.json", import.meta.url)));
const FR = JSON.parse(readFileSync(new URL("./frases.json", import.meta.url)));
const DOY = Math.floor((new Date(HOJE + "T12:00:00Z") - new Date(HOJE.slice(0, 4) + "-01-01T12:00:00Z")) / 864e5) + 1;
// mesma ideia das frases do app: ordem embaralhada por ano, sem repetir até acabar a lista
function doDia(lista, sal) { const n = lista.length; if (!n) return null; const y = +HOJE.slice(0, 4); let a = (y * 2654435761 + sal) >>> 0; const ord = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { a = (Math.imul(a, 1103515245) + 12345) >>> 0; const j = a % (i + 1); [ord[i], ord[j]] = [ord[j], ord[i]]; }
  const ciclo = Math.floor(DOY / n); return lista[ord[(DOY + ciclo * 7) % n]]; }
const deQuem = (q, p) => q === p || q === "casal" || !q;
const DOMINGO = new Date(HOJE + "T12:00:00Z").getUTCDay() === 0;
// manda uma vez por dia, a partir do horário (com folga de 2h se o GitHub atrasar)
const naHora = h => MIN >= h * 60 && MIN < h * 60 + 150;
const ehFatura = c => c.fatura === true || (c.fatura !== false && !c.pessoa && /^cart[aã]o/i.test(String(c.nome || "").trim()));

function cartoesTodos() {
  const PAD = [{ id: "nubank", nome: "Nubank Ruth", dono: "ruth", dia: 28 }, { id: "nubank-re", nome: "Nubank Rê", dono: "renan", dia: 19 }, { id: "itau", nome: "Itaú", dono: "ruth", dia: 6 }];
  return PAD.map(c => { const o = Object.assign({}, c, cartoes.find(x => x.id === c.id) || {}); if (!o.fechaOk) o.dia = c.dia; return o; })
    .concat(cartoes.filter(c => !PAD.some(d => d.id === c.id))).filter(c => c.ativo !== false && c.dia);
}
// contas do casal que vencem entre hoje e +dias (e atrasadas do mês), sem valores
function contasAte(dias, filtro) {
  const out = [], lim = addDias(HOJE, dias);
  for (const m of [addMeses(ymDe(HOJE), -1), ymDe(HOJE), addMeses(ymDe(HOJE), 1)]) for (const c of contas) {
    if (c.pessoa || ehFatura(c) || (filtro && !filtro(c))) continue;
    if (c.inicio && m < c.inicio) continue; if (c.fim && m > c.fim) continue;
    if (c.freq === "anual" && +m.slice(5, 7) !== (+c.mesAnual || 1)) continue;
    if (c.pagos && c.pagos[m]) continue;
    const v = vencNoMes(c.dia, m); if (v > lim || v < addDias(HOJE, -20)) continue;
    out.push({ t: c.nome || "Conta", v });
  }
  return out.sort((a, b) => a.v.localeCompare(b.v));
}
function faturasAte(dias, p) { const out = []; for (const c of cartoesTodos()) { if (p && c.dono !== p && p !== "todos") continue; for (const m of [ymDe(HOJE), addMeses(ymDe(HOJE), 1)]) { const v = vencNoMes(c.dia, m), n = diasAte(v); if (n >= 0 && n <= dias) out.push({ t: "Fatura " + (c.nome || "cartão"), v }); } } return out.sort((a, b) => a.v.localeCompare(b.v)); }
const quando = v => { const n = diasAte(v); return n < 0 ? "atrasada" : n === 0 ? "hoje" : n === 1 ? "amanhã" : dataTxt(v).split(",")[0] + " " + new Date(v + "T12:00:00Z").getUTCDate(); };
const listaTxt = (xs, max = 4) => xs.slice(0, max).map(x => `${x.t} (${quando(x.v)})`).join(" · ") + (xs.length > max ? ` e mais ${xs.length - max}` : "");
function entregasAte(dias) {
  const re = /prova|avalia|exame|\bAF\b|\bAV\d?\b|semin|TCC/i, lim = addDias(HOJE, dias);
  return eventos.filter(e => e.data >= HOJE && e.data <= lim && deQuem(e.quem, "ruth") && ((e.area || "") === "faculdade" || re.test(e.titulo || ""))).map(e => ({ t: e.titulo || "Prova", v: e.data }))
    .concat(psi.filter(x => x.tipo === "entrega" && !x.feito && x.data && x.data >= HOJE && x.data <= lim).map(x => ({ t: x.titulo || "Entrega", v: x.data }))).sort((a, b) => a.v.localeCompare(b.v));
}
const agendaDe = (p, de, ate) => eventos.filter(e => e.data >= de && e.data <= ate && deQuem(e.quem, p)).sort((a, b) => (a.data + (a.hora || "99")).localeCompare(b.data + (b.hora || "99")));

// recados (saem a qualquer hora, até de madrugada)
for (const r of recados.filter(x => !x.enviado && x.para)) {
  const ok = await mandar(r.para, "recado", null, { title: r.para === r.de ? "🔔 Teste do Nosso Dia" : r.para === "ruth" ? "💌 Recadinho do Rê" : "💌 Rádio da equipe: recado da Ruth", body: String(r.texto || "").slice(0, 180), tag: "recado-" + r.id });
  if (ok) await db.collection("recados").doc(r.id).update({ enviado: true, enviadoEm: new Date().toISOString() });
}

if (!SILENCIO) {
  for (const p of ["ruth", "renan"]) {
    if (!push.some(s => s.perfil === p)) continue;
    const ru = p === "ruth";

    // antes de cada compromisso (até 75 min antes)
    for (const e of eventos.filter(e => e.data === HOJE && e.hora && deQuem(e.quem, p))) {
      const falta = minDe(e.hora) - MIN;
      if (falta > 0 && falta <= 75) await mandar(p, "agenda", `ev-${e.id}-${e.data}-${e.hora}-${p}`, { title: ru ? "🕯️ Daqui a pouco" : "📻 Box, box: daqui a pouco", body: `${e.hora} · ${e.titulo || "Compromisso"}${e.quem === "casal" ? " (vocês dois)" : ""}`, tag: "ev-" + e.id });
    }

    // 8h: versículo (cada um com o seu)
    if (naHora(8)) { const v = doDia(BIBLIA, ru ? 11 : 22); await mandar(p, "biblia", `bib-${HOJE}-${p}`, { title: ru ? "🕊️ Versículo do dia" : "🕊️ Palavra do dia", body: `“${v[0]}” (${v[1]})`, tag: "biblia" }); }

    // domingo 8h: resumo da semana (para os dois)
    if (DOMINGO && naHora(8)) {
      const ag = agendaDe(p, HOJE, addDias(HOJE, 6)), cs = contasAte(6).concat(faturasAte(6, "todos")).sort((a, b) => a.v.localeCompare(b.v));
      const partes = [];
      partes.push(ag.length ? `Agenda: ${ag.length} compromisso${ag.length > 1 ? "s" : ""}, ${ag.slice(0, 3).map(e => `${e.titulo} (${quando(e.data)})`).join(", ")}${ag.length > 3 ? "…" : ""}.` : "Agenda livre por enquanto.");
      if (cs.length) partes.push(`Contas: ${listaTxt(cs, 3)}.`);
      if (ru) { const en = entregasAte(6); if (en.length) partes.push(`Faculdade: ${listaTxt(en, 2)}.`); }
      await mandar(p, "semana", `sem-${HOJE}-${p}`, { title: ru ? "🗺️ O mapa da semana" : "🏁 Grid da semana", body: partes.join(" "), tag: "semana" });
    }

    if (ru) {
      // 9h: psicologia (conceito ou frase conferida, alternando)
      if (naHora(9)) {
        if (DOY % 3 === 1 && FR.CITAS_PSI.length) { const c = doDia(FR.CITAS_PSI, 33); await mandar(p, "psicologia", `psi-${HOJE}`, { title: "🛋️ Divã da Ruth", body: `“${c[0]}” (${c[1]})`, tag: "psi" }); }
        else { const c = doDia(FR.FRASES_PSI, 33); await mandar(p, "psicologia", `psi-${HOJE}`, { title: `🛋️ Conceito do dia: ${c[0]}`, body: `${c[1]} (${c[2]} · ${c[3]})`, tag: "psi" }); }
      }
      // 10h: livro (frases marcantes que ela salvou na Estante)
      if (naHora(10)) {
        const comFrase = livros.filter(b => String(b.quotes || "").trim()), lendo = livros.filter(b => b.status === "lendo");
        let corpo, titulo = "📚 Da sua estante";
        if (comFrase.length) { const b = doDia(comFrase, 44); const q = String(b.quotes).trim().split(/\n+/).filter(Boolean); const fr = q[DOY % q.length].replace(/^["“]|["”]$/g, ""); corpo = `“${fr.slice(0, 200)}” (${b.titulo || "livro"}${b.autor ? ", " + b.autor : ""})`; }
        else if (lendo.length) { const b = doDia(lendo, 44); titulo = "📖 Lendo agora"; corpo = `${b.titulo}${b.autor ? ", de " + b.autor : ""}. Que tal umas páginas hoje? Salve as frases marcantes na Estante que elas aparecem aqui.`; }
        else corpo = "Que tal escolher o próximo livro? Salve as frases marcantes na Estante que elas aparecem aqui.";
        await mandar(p, "livro", `liv-${HOJE}`, { title: titulo, body: corpo, tag: "livro" });
      }
      // 12h: resumo do dia
      if (naHora(12)) {
        const ag = agendaDe(p, HOJE, HOJE).filter(e => !e.hora || minDe(e.hora) >= MIN - 30), cs = contasAte(3).concat(faturasAte(3, "todos")).sort((a, b) => a.v.localeCompare(b.v)), en = entregasAte(7);
        const partes = [ag.length ? `Agenda: ${ag.slice(0, 3).map(e => `${e.hora || "dia todo"} ${e.titulo}`).join(" · ")}${ag.length > 3 ? "…" : ""}.` : "Tarde livre na agenda."];
        if (cs.length) partes.push(`Contas: ${listaTxt(cs, 3)}.`);
        if (en.length) partes.push(`Faculdade: ${listaTxt(en, 2)}.`);
        await mandar(p, "resumo", `res-${HOJE}`, { title: sorteia(["📖 O enredo de hoje", "🏰 Resumo do dia", "✒️ A página de hoje"]), body: partes.join(" "), tag: "resumo" });
      }
    } else {
      // 10h: contas e faturas + trocadilho de F1
      if (naHora(10)) {
        const cs = contasAte(7).concat(faturasAte(7, "todos")).sort((a, b) => a.v.localeCompare(b.v)), f = doDia(FR.FRASES_RE, 55);
        await mandar(p, "contas", `con-${HOJE}`, { title: cs.length ? `🏎️ ${cs.length} conta${cs.length > 1 ? "s" : ""} na pista esta semana` : "🏁 Pista limpa: nenhuma conta na semana", body: (cs.length ? listaTxt(cs, 4) + ". " : "") + (f ? f[0] : ""), tag: "contas" });
      }
    }
  }
}

// limpeza: registros de aviso com mais de 60 dias
if (MIN < 15) {
  const velhos = await log.where("quando", "<", new Date(Date.now() - 60 * 864e5).toISOString()).limit(200).get();
  await Promise.all(velhos.docs.map(d => d.ref.delete()));
}
const pend = recados.filter(x => !x.enviado).length;
console.log(`ok: ${enviados} avisos enviados, ${falhas} falhas, ${removidos} aparelhos antigos removidos | aparelhos: ruth=${push.filter(x => x.perfil === "ruth").length} renan=${push.filter(x => x.perfil === "renan").length} | recados na fila: ${pend}`);
process.exit(0);
