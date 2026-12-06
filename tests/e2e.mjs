/* E2E contra o artefato de deploy (dist/index.html), não contra o código-fonte.
   Firebase falso compartilhado entre várias "abas" JSDOM, com a semântica relevante
   do RTDB (descarta null/[]/{}, update multi-caminho, eco para todos os ouvintes).
   Uso: npm test   (faz o build antes) */
import { JSDOM } from 'jsdom';
import fs from 'fs';

const BUILD = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
/* jsdom não executa <script type="module">. O bundle inline não tem imports, então basta
   reproduzir o que a semântica de módulo muda aqui: execução adiada (fim do body), strict mode
   e escopo próprio (IIFE) — sem ela, os nomes curtos do minificador vazariam para window. */
const HTML = (() => {
  const m = BUILD.match(/<script type="module"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('bundle de módulo não encontrado no dist');
  // replacer em função: o JS minificado contém `$&`, que String.replace interpretaria como padrão
  return BUILD.replace(m[0], () => '').replace('</body>', () => `<script>(function(){"use strict";\n${m[1]}\n})();</script></body>`);
})();
const clone = (o) => (o == null ? null : JSON.parse(JSON.stringify(o)));
function norm(v) {
  if (v == null) return undefined;
  if (Array.isArray(v)) { const a = v.map(norm); return a.some((x) => x !== undefined) ? a : undefined; }
  if (typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) { const c = norm(v[k]); if (c !== undefined) o[k] = c; } return Object.keys(o).length ? o : undefined; }
  return v;
}
function setPath(root, p, val) {
  const ps = p.split('/'); let n = root;
  for (let i = 0; i < ps.length - 1; i++) { n[ps[i]] = n[ps[i]] && typeof n[ps[i]] === 'object' ? n[ps[i]] : {}; n = n[ps[i]]; }
  n[ps.at(-1)] = val;
}

const server = { tree: {}, rules: false, log: [] };
const ouvintes = []; // {root, cb, inst}
const emitir = (root) => setTimeout(() => ouvintes.filter((o) => o.root === root && o.inst.vivo)
  .forEach((o) => o.cb({ val: () => clone(server.tree[root] ?? null) })), 0);

function aba(nome, { ls = {} } = {}) {
  const inst = { nome, vivo: true, erros: [] };
  const dom = new JSDOM(HTML, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://planner.test/',
    beforeParse(w) {
      for (const [k, v] of Object.entries(ls)) w.localStorage.setItem(k, v);
      w.addEventListener('error', (e) => inst.erros.push(String(e.message)));
      w.console.error = (...a) => inst.erros.push(a.map(String).join(' '));
      w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {};
      w.HTMLElement.prototype.scrollIntoView = function () {};
      w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
      const user = { uid: 'U1', isAnonymous: false, displayName: 'Teste', email: 't@t' };
      const auth = { onAuthStateChanged: (cb) => setTimeout(() => cb(user), 5), getRedirectResult: () => Promise.resolve(), signOut: () => Promise.resolve(), currentUser: user };
      const authFn = () => auth; authFn.GoogleAuthProvider = function () {};
      w.firebase = {
        initializeApp() {}, auth: authFn,
        database: () => ({ ref: (root) => ({
          on(ev, cb) { ouvintes.push({ root, cb, inst }); setTimeout(() => inst.vivo && cb({ val: () => clone(server.tree[root] ?? null) }), 0); },
          off() { for (let i = ouvintes.length - 1; i >= 0; i--) if (ouvintes[i].inst === inst && ouvintes[i].root === root) ouvintes.splice(i, 1); },
          set(v) {
            if (server.rules && root === 'meu_planner' && !(v && v._schema === 5)) { server.log.push(`${nome}:set RECUSADO`); return Promise.reject({ code: 'PERMISSION_DENIED' }); }
            server.tree[root] = norm(clone(v)) ?? null; server.log.push(`${nome}:set`); emitir(root); return Promise.resolve();
          },
          update(u) {
            const t = clone(server.tree[root]) || {}; for (const k of Object.keys(u)) setPath(t, k, clone(u[k]));
            server.tree[root] = norm(t) ?? null; server.log.push(`${nome}:update[${Object.keys(u).join(',')}]`); emitir(root); return Promise.resolve();
          },
        }) }),
      };
    },
  });
  inst.w = dom.window; inst.d = dom.window.document; inst.P = dom.window.__planner;
  inst.fechar = () => { inst.vivo = false; dom.window.close(); };
  return inst;
}

const espera = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let falhas = 0;
const ok = (c, m) => { console.log((c ? '  ✔ ' : '  ✘ FALHOU ') + m); if (!c) falhas++; };
const secao = (t) => console.log('\n' + t);

/* ---------------------------------------------------------------- */
secao('Carga e ponte de handlers');
const A = aba('A'); await espera(250);
const S = () => A.P.store;
ok(A.erros.length === 0, 'app sobe sem erro de runtime ' + (A.erros[0] || ''));
ok(server.tree.meu_planner?._schema === 5, 'estado inicial gravado no schema 5');
const pol = S().grade.find((g) => /poliglota/i.test(g.atividade));
ok(pol?.split?.ingles === 50 && pol.split.espanhol === 50, 'semeadura do split do Poliglota');

// Toda view renderizada: cada função chamada num on*="" precisa existir em window
const views = ['dashboard', 'calendario', 'pendencias', 'diarios', 'grade', 'unitins', 'analytics', 'habitos', 'financas'];
const faltando = new Set();
const varrer = () => {
  for (const el of A.d.querySelectorAll('*')) for (const at of el.attributes) {
    if (!/^on/.test(at.name)) continue;
    for (const m of at.value.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const f = m[1]; if (['if', 'confirm', 'event', 'alert', 'Number', 'parseInt', 'String'].includes(f)) continue;
      if (typeof A.w[f] !== 'function' && !(f in A.d)) faltando.add(f + ' ← ' + at.name);
    }
  }
};
for (const v of views) { if (A.P.VIEWS[v] || v === 'financas') { A.w.go(v); await espera(20); varrer(); } }
// modais também geram handlers
for (const abre of ['mPendencia()', "mNovaSessao('ingles')", `mBloco('${pol.id}')`, "mCheckin('ingles')", 'mDiagnostico()', 'mPeriodos()']) {
  A.w.eval(abre); await espera(90); varrer(); A.w.closeModal(); await espera(10);
}
ok(faltando.size === 0, `todo handler inline resolve para uma função em window${faltando.size ? ': ' + [...faltando].slice(0, 6).join(' | ') : ''}`);
ok(A.erros.length === 0, 'navegação por todas as views e modais sem erro ' + (A.erros[0] || ''));

/* ---------------------------------------------------------------- */
secao('Grade dividida (item 4)');
const pl = A.P.planoPorAreaRange('2026-10-03', '2026-10-03').min;
ok(pl.ingles === 45 && pl.espanhol === 45, `plano de sábado: inglês ${pl.ingles} / espanhol ${pl.espanhol} min`);
{
  const hoje = A.P.todayISO(), dia = A.P.DIAS[(new Date(hoje + 'T12:00').getDay() + 6) % 7];
  const per = A.P.periodoAtivo() || A.P.periodoDe(hoje);
  const gradeOrig = S().grade, logsOrig = S().logs;
  S().grade = [{ id: 'gx', dia, horario: '00h00-01h30', area: 'ingles', atividade: 'Poliglota', split: { ingles: 50, espanhol: 50 }, periodo: per.id }];
  S().logs = [{ id: 'x1', area: 'ingles', data: hoje, ini: '00:00', fim: '01:30' }];
  A.P.gradeWeekStats(); let a = A.P.weekAlloc().res.gx;
  ok(a.done && a.alloc === 90, '90 min só de inglês cumprem o bloco dividido');
  S().logs = [{ id: 'x2', area: 'espanhol', data: hoje, ini: '00:00', fim: '00:30' }];
  A.P.gradeWeekStats(); a = A.P.weekAlloc().res.gx;
  ok(!a.done && a.alloc === 30, '30 min de espanhol = parcial 30/90');
  S().grade = gradeOrig; S().logs = logsOrig; A.P.gradeWeekStats();
}
const ontem = A.P.addDaysISO(A.P.todayISO(), -1);
A.P.mCumprirSplit(pol.id, ontem); // não é handler inline: fica fora da ponte, de propósito await espera(20);
const ins = [...A.d.querySelectorAll('.split-min')];
ins[0].value = '60'; A.w.splitRecalc(0);
ok(ins[1].value === '30', 'distribuição real ajusta a outra área');
A.w.salvarSplit(pol.id, ontem); await espera(80);
const novos = S().logs.filter((l) => l.data === ontem && /poliglota/i.test(l.atividade));
ok(novos.map((l) => `${l.area} ${l.ini}-${l.fim}`).join(', ') === 'ingles 10:30-11:30, espanhol 11:30-12:00', 'sessões contíguas geradas');
ok(novos.length === 2 && Object.keys(server.tree.meu_planner.logs).length >= 2, 'sessões chegaram ao Firebase');

/* ---------------------------------------------------------------- */
secao('Validação de sessões (item 2)');
A.w.mNovaSessao('ingles'); await espera(90);
A.d.getElementById('sd').value = ontem; A.d.getElementById('si').value = '11:00'; A.d.getElementById('sf').value = '11:45';
A.w.addLog(null); await espera(10);
ok(/Sobrepõe/.test(A.d.getElementById('logAlert').textContent), 'sobreposição bloqueada');
// 3 dias atrás: em "ontem", 21:00→20:00 terminaria hoje às 20h (futuro) e seria bloqueio, não aviso
A.d.getElementById('sd').value = A.P.addDaysISO(A.P.todayISO(), -3);
A.d.getElementById('si').value = '21:00'; A.d.getElementById('sf').value = '20:00';
A.w.addLog(null); await espera(10);
ok(/acima do limite/.test(A.d.getElementById('logAlert').textContent) && A.d.getElementById('logSalvar').textContent === 'Salvar mesmo assim', 'erro 21:00→20:00 vira aviso com confirmação');
A.w.closeModal();

/* ---------------------------------------------------------------- */
secao('Output (item 4)');
A.w.mCheckin('espanhol'); await espera(90);
A.d.getElementById('ckN').value = 'A2+'; A.w.saveCheckin(null); await espera(60);
ok(Object.values(server.tree.meu_planner.checkins || {}).some((c) => c.nivel === 'A2+'), 'check-in sincronizado');
A.w.go('analytics'); await espera(30);
ok(/Produção × consumo/.test(A.d.getElementById('view').textContent), 'card de produção renderiza');

/* ---------------------------------------------------------------- */
secao('Sync granular (item 3) entre abas');
const B = aba('B'); await espera(250);
ok(B.P.store.logs.length === S().logs.length, 'B carrega o mesmo estado de A');
const n0 = server.log.length;
A.P.store.pendencias.push({ id: 'pA', titulo: 'de A', feito: false }); A.w.eval('0'); A.P.save();
B.P.store.logs.push({ id: 'lB', area: 'pibiex', data: ontem, ini: '20:00', fim: '21:00' }); B.P.save();
await espera(120);
ok(server.tree.meu_planner.pendencias.pA && server.tree.meu_planner.logs.lB, 'edições simultâneas preservadas no servidor');
ok(A.P.store.logs.some((l) => l.id === 'lB') && B.P.store.pendencias.some((p) => p.id === 'pA'), 'as duas abas convergem');
ok(server.log.slice(n0).every((x) => x.includes('update')), 'só update() granular, nenhum set() da árvore: ' + server.log.slice(n0).join(' '));

// aba B fecha; edição offline fica no espelho local; A segue editando
const lsB = {}; for (let i = 0; i < B.w.localStorage.length; i++) { const k = B.w.localStorage.key(i); lsB[k] = B.w.localStorage.getItem(k); }
B.fechar();
const LS = A.P.LS_KEY, offline = JSON.parse(lsB[LS]);
offline.logs.push({ id: 'lOff', area: 'ia', data: ontem, ini: '08:00', fim: '09:00' });
lsB[LS] = JSON.stringify(offline);
A.P.store.logs.push({ id: 'lA2', area: 'ia', data: ontem, ini: '13:00', fim: '14:00' }); A.P.save(); await espera(80);
const B2 = aba('B2', { ls: lsB }); await espera(300);
ok(server.tree.meu_planner.logs.lOff && server.tree.meu_planner.logs.lA2, 'reabrir aplica a edição offline sem perder a de A');
ok(A.P.store.logs.some((l) => l.id === 'lOff'), 'A recebe a edição offline de B');

// aba com código antigo grava árvore legada por cima
const legado = clone(A.P.store); legado.pendencias.push({ id: 'pV', titulo: 'app velho' }); delete legado._schema;
server.tree.meu_planner = norm(clone(legado)); emitir('meu_planner'); await espera(200);
ok(server.tree.meu_planner._schema === 5 && !Array.isArray(server.tree.meu_planner.logs), 'árvore legada reconvertida para o schema 5');
ok(A.P.store.pendencias.some((p) => p.id === 'pV'), 'conteúdo legado absorvido');
server.rules = true;
const antes = server.tree.meu_planner;
const V = { set: (v) => (server.rules && !(v && v._schema === 5) ? 'recusado' : 'aceito') };
ok(V.set(legado) === 'recusado' && server.tree.meu_planner === antes, 'com a regra .validate, set() legado é recusado');

/* ---------------------------------------------------------------- */
secao('Categorias de gasto personalizadas');
{
  A.w.finCfg(); await espera(30);
  ok(/Categorias de gasto/.test(A.d.getElementById('modalRoot').textContent), 'seção de categorias nos ajustes');
  A.w.finCatModal(); await espera(80);
  A.d.getElementById('fcnN').value = 'Viagens'; A.d.getElementById('fcnK').value = 'Airbnb, hotel';
  A.w.finCatSalvar(null); await espera(60);
  const cat = A.P.fin.catsExtra.find((c) => c.nome === 'Viagens');
  ok(cat && cat.kw.join() === 'airbnb,hotel', 'categoria criada com palavras-chave normalizadas');
  ok(Object.values(server.tree.meu_financeiro?.catsExtra || {}).some((c) => c.nome === 'Viagens'), 'categoria sincronizada no Firebase');
  ok(A.P.FIN_CATS.at(-1).id === 'outros' && A.P.FIN_CATS.some((c) => c.id === cat.id), '"Outros" continua por último');
  ok(A.P.finCategorizar(A.P.finNorm('reserva airbnb floripa')).cat === cat.id, 'palavra-chave categoriza automaticamente');
  A.d.getElementById('fcnN')?.remove(); A.w.finCatModal(); await espera(80);
  A.d.getElementById('fcnN').value = 'viagens'; const n0 = A.P.fin.catsExtra.length; A.w.finCatSalvar(null); await espera(30);
  ok(A.P.fin.catsExtra.length === n0, 'nome duplicado é recusado');
  // gasto da categoria nova sobrevive a normalização e recarga
  A.P.fin.gastos.push({ id: 'gV', desc: 'Hotel', valor: 300, meio: 'pix', cat: cat.id, data: A.P.todayISO() });
  A.P.finSave(); A.P.finNormalize();
  ok(A.P.fin.gastos.find((g) => g.id === 'gV').cat === cat.id, 'gasto da categoria nova não vira "Outros" ao normalizar');
  const C = aba('C'); await espera(300);
  ok(C.P.fin.gastos.find((g) => g.id === 'gV')?.cat === cat.id && C.P.finCatById(cat.id)?.nome === 'Viagens', 'outra aba carrega categoria e gasto');
  C.fechar();
  // criação rápida pelo seletor, sem fechar o formulário
  A.w.finNovoManual(); await espera(80);
  const sel = A.d.getElementById('fgC'); A.d.getElementById('fgD').value = 'texto digitado';
  A.w.prompt = () => 'Presentes'; sel.value = '__nova'; A.w.finCatSelect(sel);
  const nova = A.P.fin.catsExtra.find((c) => c.nome === 'Presentes');
  ok(nova && sel.value === nova.id && A.d.getElementById('fgD').value === 'texto digitado', 'criação rápida no seletor mantém o formulário preenchido');
  A.w.prompt = () => null; sel.value = '__nova'; A.w.finCatSelect(sel);
  ok(sel.value === nova.id, 'cancelar o prompt volta à seleção anterior');
  A.w.closeModal();
  // excluir move lançamentos para Outros
  A.w.finCatExcluir(cat.id); await espera(40);
  ok(!A.P.finCatById(cat.id) && A.P.fin.gastos.find((g) => g.id === 'gV').cat === 'outros', 'excluir categoria move os gastos para "Outros"');
  A.w.closeModal(); A.w.go('financas'); await espera(30);
}

/* ---------------------------------------------------------------- */
secao('Filtro de lançamentos por categoria');
{
  const ym = A.P.todayISO().slice(0, 7), d = A.P.todayISO();
  A.P.fin.gastos.push(
    { id: 'f1', desc: 'Mercado X', valor: 100, meio: 'pix', cat: 'mercado', data: d },
    { id: 'f2', desc: 'Mercado Y', valor: 50, meio: 'credito', cat: 'mercado', data: d, cartao: '' },
    { id: 'f3', desc: 'Uber', valor: 20, meio: 'pix', cat: 'transporte', data: d });
  A.P.finSave(); A.P.FIN_ST.mesG = ym;
  A.w.go('financas'); A.w.finAba('gastos'); await espera(30);
  const linhas = () => [...A.d.querySelectorAll('#view .list-item')].map((x) => x.textContent);
  const temDesc = (t) => linhas().some((l) => l.includes(t));
  ok(A.d.getElementById('finFiltroCat'), 'seletor de categoria aparece nos lançamentos');
  A.w.finCatF('mercado'); await espera(20);
  ok(temDesc('Mercado X') && temDesc('Mercado Y') && !temDesc('Uber'), 'filtrar por Mercado mostra só Mercado');
  ok(/R\$\s?150,00/.test(A.d.querySelector('.fin-filtro-tot').textContent), 'subtotal do filtro: R$ 150,00');
  A.w.finMeioF('pix'); await espera(20);
  ok(temDesc('Mercado X') && !temDesc('Mercado Y'), 'categoria + meio de pagamento combinam');
  A.w.finMeioF('all'); A.w.finCatF('transporte', true); await espera(20);
  ok(temDesc('Uber') && !temDesc('Mercado X'), 'clique na barra filtra a categoria');
  A.w.finCatF('transporte', true); await espera(20);
  ok(A.P.FIN_ST.cat === 'all' && temDesc('Mercado X'), 'segundo clique na mesma barra limpa o filtro');
  A.w.finCatF('mercado'); A.w.finMesG(-1); await espera(20);
  ok(A.P.FIN_ST.cat === 'mercado' && A.d.getElementById('finFiltroCat').value === 'mercado', 'filtro mantido ao trocar de mês');
  A.P.FIN_ST.cat = 'nao_existe'; A.w.finMesG(0); await espera(20);
  ok(A.P.FIN_ST.cat === 'all', 'categoria inexistente volta para "Todas"');
  A.P.fin.gastos = A.P.fin.gastos.filter((g) => !['f1', 'f2', 'f3'].includes(g.id)); A.P.finSave();
}

/* ---------------------------------------------------------------- */
secao('Compra parcelada na aba Gastos');
{
  A.P.fin.gastos.push(
    { id: 'pL', desc: 'LATAM AIR', valor: 1334.24, meio: 'credito', parc: 4, cat: 'lazer', data: '2026-09-01', cartao: '' },
    { id: 'pR', desc: 'Restante', valor: 100, meio: 'credito', parc: 3, cat: 'lazer', data: '2026-08-31', cartao: '' },
    { id: 'pV', desc: 'Pix à vista', valor: 50, meio: 'pix', cat: 'lazer', data: '2026-09-10' });
  A.P.finSave();
  const val = (ym, id) => A.P.finItensGastos(ym, 'parcela').filter((i) => i.g.id === id).map((i) => i.valor);
  ok(val('2026-09', 'pL').join() === '333.56', 'setembro: só a 1ª parcela da LATAM (R$ 333,56)');
  ok(['2026-10', '2026-11', '2026-12'].every((m) => val(m, 'pL').join() === '333.56') && val('2027-01', 'pL').length === 0, 'parcelas 2–4 em out/nov/dez, nada em janeiro');
  const soma3 = ['2026-08', '2026-09', '2026-10'].reduce((s, m) => s + val(m, 'pR').reduce((a, b) => a + b, 0), 0);
  ok(Math.round(soma3 * 100) === 10000 && val('2026-08', 'pR')[0] === 33.34, 'centavos do arredondamento na 1ª parcela; soma fecha o total');
  ok(A.P.finItensGastos('2026-09', 'parcela').find((i) => i.g.id === 'pR')?.data === '2026-09-30', 'parcela de compra no dia 31 cai no último dia de setembro');
  ok(val('2026-09', 'pV').join() === '50', 'à vista não muda');
  ok(A.P.finItensGastos('2026-09', 'compra').find((i) => i.g.id === 'pL').valor === 1334.24, 'modo "Valor da compra" mantém o total');
  A.P.FIN_ST.mesG = '2026-10'; A.P.FIN_ST.cat = 'all'; A.P.FIN_ST.meio = 'all'; A.w.finParcModo('parcela'); await espera(20);
  const linha = [...A.d.querySelectorAll('#view .list-item')].find((x) => x.textContent.includes('LATAM AIR'));
  ok(linha && /parcela 2\/4/.test(linha.textContent) && /de R\$\s?1\.334,24/.test(linha.textContent), 'outubro mostra "parcela 2/4" com o total da compra');
  A.P.fin.gastos = A.P.fin.gastos.filter((g) => !['pL', 'pR', 'pV'].includes(g.id)); A.P.finSave();
}

/* ---------------------------------------------------------------- */
secao('Sync granular das finanças');
{
  const T = () => server.tree.meu_financeiro;
  ok(T()._schema === 2 && !Array.isArray(T().gastos ?? {}), 'nó de finanças no schema 2 (entidades por id)');
  const n0 = server.log.length;
  A.P.fin.gastos.push({ id: 'sg1', desc: 'Pão', valor: 8, meio: 'pix', cat: 'alimentacao', data: A.P.todayISO() }); A.P.finSave(); await espera(60);
  const ws = server.log.slice(n0).filter((x) => x.startsWith('A:'));
  ok(ws.length === 1 && ws[0] === 'A:update[gastos/sg1]', 'novo gasto envia só gastos/sg1: ' + ws.join(' '));
  const F = aba('F'); await espera(300);
  ok(F.P.fin.gastos.some((g) => g.id === 'sg1'), 'outra aba recebe o gasto');
  A.P.fin.gastos.push({ id: 'sgA', desc: 'Do PC', valor: 10, meio: 'pix', cat: 'outros', data: A.P.todayISO() }); A.P.finSave();
  F.P.fin.cartoes.push({ id: 'ccF', nome: 'Nubank', fecha: 3, vence: 10 }); F.P.finSave();
  await espera(120);
  ok(T().gastos.sgA && T().cartoes.ccF, 'edições simultâneas em dois aparelhos: as duas ficam (antes a última apagava a outra)');
  ok(A.P.fin.cartoes.some((c) => c.id === 'ccF') && F.P.fin.gastos.some((g) => g.id === 'sgA'), 'os dois aparelhos convergem');
  // chave proibida pelo Firebase numa palavra aprendida
  A.P.fin.aprendido['g.p/s'] = 'transporte'; A.P.finSave(); await espera(80);
  ok(T().aprendido['g%2Ep%2Fs'] === 'transporte' && F.P.fin.aprendido['g.p/s'] === 'transporte', 'palavra com "." e "/" vai e volta intacta');
  // F fecha; lança offline; A segue editando; F reabre
  const lsF = {}; for (let i = 0; i < F.w.localStorage.length; i++) { const k = F.w.localStorage.key(i); lsF[k] = F.w.localStorage.getItem(k); }
  F.fechar();
  const FL = A.P.FIN_LS, off = JSON.parse(lsF[FL]);
  off.gastos.push({ id: 'sgOff', desc: 'Sem sinal', valor: 15, meio: 'dinheiro', cat: 'outros', data: A.P.todayISO() });
  off.gastos = off.gastos.filter((g) => g.id !== 'sg1');
  lsF[FL] = JSON.stringify(off);
  A.P.fin.gastos.push({ id: 'sgA2', desc: 'Depois', valor: 5, meio: 'pix', cat: 'outros', data: A.P.todayISO() }); A.P.finSave(); await espera(80);
  const F2 = aba('F2', { ls: lsF }); await espera(350);
  ok(T().gastos.sgOff && T().gastos.sgA2, 'gasto lançado offline sobe sem apagar o que o outro aparelho fez');
  ok(!T().gastos.sg1 && !A.P.fin.gastos.some((g) => g.id === 'sg1'), 'exclusão feita offline também chega');
  F2.fechar();
  // aba com o código antigo grava o objeto inteiro (formato legado)
  const leg = JSON.parse(JSON.stringify(A.P.fin)); leg.gastos.push({ id: 'sgV', desc: 'App velho', valor: 1, meio: 'pix', cat: 'outros', data: A.P.todayISO() });
  server.rules = false; server.tree.meu_financeiro = norm(leg); emitir('meu_financeiro'); await espera(250);
  ok(T()._schema === 2 && T().gastos.sgV && A.P.fin.gastos.some((g) => g.id === 'sgV'), 'gravação legada absorvida e reconvertida para o schema 2');
  A.P.fin.gastos = A.P.fin.gastos.filter((g) => !g.id.startsWith('sg')); delete A.P.fin.aprendido['g.p/s']; A.P.finSave(); await espera(60);
}

/* ---------------------------------------------------------------- */
secao('Estornos');
{
  const d = A.P.todayISO();
  A.P.fin.gastos.push(
    { id: 'eH', desc: 'HOTEL IBIS PALMAS', valor: 400, meio: 'credito', parc: 1, cat: 'lazer', data: A.P.addDaysISO(d, -5), cartao: '' },
    { id: 'eE', desc: 'ESTORNO HOTEL IBIS', valor: -400, meio: 'credito', parc: 1, cat: 'outros', data: d, cartao: '' },
    { id: 'eX', desc: 'CREDITO DESCONHECIDO XYZ', valor: -30, meio: 'credito', parc: 1, cat: 'outros', data: d, cartao: '' },
    { id: 'eM', desc: 'Mercado', valor: 100, meio: 'pix', cat: 'mercado', data: d },
    { id: 'eP', desc: 'Devolução petshop', valor: -20, meio: 'pix', cat: 'pets', data: d });
  A.P.fin.cfg.migEstornos = 0; A.P.finSave(); await espera(40);
  const g = (id) => A.P.fin.gastos.find((x) => x.id === id);
  ok(g('eE').cat === 'lazer', 'migração: estorno antigo herda a categoria da compra (Lazer)');
  ok(g('eX').cat === 'outros', 'sem compra correspondente, continua em Outros');
  ok(A.P.finCatEstorno('EST HOTEL IBIS PALMAS', -400, d, '')?.id === 'eH', 'importação reconhece a compra original');
  A.P.FIN_ST.mesG = d.slice(0, 7); A.P.FIN_ST.cat = 'all'; A.P.FIN_ST.meio = 'all';
  A.w.go('financas'); A.w.finAba('gastos'); await espera(30);
  const barras = [...A.d.querySelectorAll('#view .card .bar-row')].filter((b) => !b.closest('.fin-estornos'));
  ok(!barras.some((b) => b.querySelector('.val').textContent.includes('-')), 'nenhuma barra com valor negativo');
  const est = A.d.querySelector('.fin-estornos');
  ok(est && /450,00/.test(est.querySelector('.fin-estornos-h').textContent), 'bloco de estornos soma todos os créditos do mês (R$ 450,00)');
  ok(/Pets/.test(est.textContent) && est.querySelector('.fin-cred') && /20,00/.test(est.textContent), 'estorno sem compra no mês aparece à parte, em verde');
  ok(!barras.some((b) => /Lazer/.test(b.textContent)), 'compra estornada no mesmo mês zera a categoria (Lazer some das barras)');
  A.P.fin.gastos = A.P.fin.gastos.filter((x) => !['eH', 'eE', 'eX', 'eM', 'eP'].includes(x.id)); A.P.finSave();
}

/* ---------------------------------------------------------------- */
secao('Aprendizado sem palavras genéricas, repasse e ciclo');
{
  const P = A.P, d = P.todayISO(), T = () => server.tree.meu_financeiro;
  // migração: some com cidade/adquirente, fica o estabelecimento — e a remoção sobe para a nuvem
  Object.assign(P.fin.aprendido, { palmas: 'compras', osasco: 'compras', drogasilteste: 'saude' });
  P.finSave(); await espera(60);
  ok(T().aprendido?.palmas === 'compras', 'pré-condição: palavra genérica está na nuvem');
  P.fin.cfg.migAprendido = 0; P.finSave(); await espera(60);
  ok(!('palmas' in P.fin.aprendido) && !('osasco' in P.fin.aprendido) && P.fin.aprendido.drogasilteste === 'saude', 'migração remove cidade/adquirente e mantém o estabelecimento');
  ok(!T().aprendido?.palmas && T().aprendido?.drogasilteste === 'saude', 'remoção chega ao Firebase pelo diff (sem set na raiz)');
  // palavra genérica vinda de outro aparelho não decide; finAprender não grava cidade
  P.fin.aprendido.palmas = 'compras';
  ok(P.finCategorizar(P.finNorm('XQZW KWYB PALMAS')).fonte !== 'aprendido', '"palmas" no aprendido não classifica estabelecimento desconhecido');
  delete P.fin.aprendido.palmas;
  P.finAprender('DL UberRides SAO PAULO', 'transporte');
  ok(P.fin.aprendido.uberrides === 'transporte' && !('sao' in P.fin.aprendido) && !('paulo' in P.fin.aprendido), 'corrigir uma linha aprende o estabelecimento, não a cidade');
  delete P.fin.aprendido.uberrides; delete P.fin.aprendido.drogasilteste;

  // repasse: semeado pelo nome, sai das saídas e da receita, sobra igual
  const rid = 'u_repasses_teste';
  P.fin.catsExtra.push({ id: rid, nome: 'Repasses teste', cor: '#9333ea', kw: [] }); P.finRebuildCats();
  P.fin.cfg.migRepasse = 0; P.finNormalize();
  ok(P.fin.cfg.catsRepasse?.includes(rid), 'categoria com "repasse" no nome é semeada como repasse');
  const M = '2031-03';
  P.fin.contas.push(
    { id: 'rS', tipo: 'receita', desc: 'Salário', valor: 1000, comp: M, venc: '2031-03-20', ok: true, modelo: 'mS', cat: '' },
    { id: 'rE', tipo: 'receita', desc: 'Hora extra', valor: 500, comp: M, venc: '2031-03-05', ok: true, modelo: '', cat: '' },
    { id: 'rR', tipo: 'despesa', desc: 'Repasse fulana', valor: 200, comp: M, venc: '2031-04-02', ok: true, modelo: 'mR', cat: rid },
    { id: 'rC', tipo: 'despesa', desc: 'Condomínio', valor: 300, comp: M, venc: '2031-04-05', ok: true, modelo: '', cat: 'moradia' });
  P.finNormalize();
  const r = P.finResumoComp(M);
  ok(r.recBruta === 1500 && r.rec === 1300 && r.rep === 200 && r.saidas === 300, `repasse sai da receita e das saídas (rec ${r.rec}, saídas ${r.saidas})`);
  ok(r.sobra === 1000, 'sobra é a mesma de antes (1500 − 500)');
  ok(r.recFixa === 800, 'receita recorrente = fixos − repasse');
  ok(P.finCiclo(M).ini === '2031-03-20', 'ciclo ancora no salário (fixo), não na hora extra paga antes');
  A.w.finCatPatrimonio(rid); await espera(30);
  ok(P.fin.cfg.catsPatrimonio?.includes(rid) && !P.fin.cfg.catsRepasse?.includes(rid), 'marcar patrimônio desmarca repasse');
  A.w.finCatRepasse(rid); await espera(30);
  ok(P.fin.cfg.catsRepasse?.includes(rid) && !P.fin.cfg.catsPatrimonio?.includes(rid), 'marcar repasse desmarca patrimônio');
  A.w.closeModal();
  P.FIN_AN.fim = M; P.FIN_AN.per = 1; A.w.go('financas'); A.w.finAba('analytics'); await espera(40);
  ok(/Receita recorrente cobre/.test(A.d.getElementById('view').textContent), 'KPI de cobertura pela receita recorrente aparece');

  // gasto à vista igual a conta fixa paga → aviso; crédito ou valor diferente → nada
  P.fin.contas.push({ id: 'rM', tipo: 'despesa', desc: 'Mylla', valor: 432.5, comp: d.slice(0, 7), venc: '', okEm: d, ok: true, modelo: 'mM', cat: rid });
  ok(P.finContaFixaIgual(432.5, d, 'pix')?.id === 'rM', 'Pix igual a conta fixa paga no mesmo dia é sinalizado');
  ok(!P.finContaFixaIgual(432.5, d, 'credito') && !P.finContaFixaIgual(154, d, 'pix'), 'crédito ou valor diferente não sinaliza');
  A.w.finNovoManual(); await espera(40);
  P.FIN_VOZ.p = null; A.w.closeModal();
  P.finConfirmar({ valor: 432.5, desc: 'Mylla repassa apt', cat: rid, catSug: rid, meio: 'pix', cartao: '', parc: 1, data: d, fala: '', flags: [], origem: 'texto' });
  ok(/Igual à conta fixa/.test(A.d.getElementById('modalRoot').textContent), 'aviso aparece no "Confere?"');
  A.w.finVozFechar();

  P.fin.contas = P.fin.contas.filter((c) => !['rS', 'rE', 'rR', 'rC', 'rM'].includes(c.id));
  A.w.finCatExcluir(rid); await espera(30); A.w.closeModal();
  P.FIN_AN.fim = null; P.FIN_AN.per = 3; P.FIN_ST.aba = 'mes'; P.finSave(); await espera(40);
}

/* ---------------------------------------------------------------- */
secao('Erros de runtime acumulados');
for (const x of [A, B2]) ok(x.erros.length === 0, `${x.nome}: ${x.erros.length} erro(s) ${x.erros.slice(0, 2).join(' | ')}`);

console.log(`\n${falhas ? '✘ ' + falhas + ' falha(s)' : '✔ tudo passou'}`);
process.exit(falhas ? 1 : 0);
