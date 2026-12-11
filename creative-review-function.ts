// Stay Cold · Creative Review — Figma Board -> Airtable, multi-format
// Auth: eigener Header x-review-key (deshalb verify_jwt=false).
//
// Formate (?format=statics|memes|branding|postcards|adcreatives|concepts|bugi|video, Default statics): eigener
// Board-Bereich, eigene Airtable-Base, eigene Review-Achsen. Siehe FORMATS unten.
// video hat KEIN Figma-Gegenstueck (figma:false) — Assets kommen ausschliesslich
// per Upload/Ingest, sync/layout/baseline/boardmap lehnen dieses Format klar ab.
//
// ROUTEN
//   POST /sync     Review-Bereich ziehen, nach Board-Struktur gruppieren,
//                  lose Bilder raeumlich clustern, Assets anlegen (?limit=N, ?gap=N,
//                  ?cache=Min — Figma-Antworten kommen aus dem Postgres-Cache)
//   POST /syncall  alle Formate in einem Durchgang (max. 2 Figma-Calls total;
//                  figma:false-Formate wie video werden uebersprungen)
//   POST /ingest   Assets aus mitgelieferten Bild-URLs anlegen, OHNE Figma
//                  {items:[{url,nodeId?,backUrls?,cluster?,position?,
//                  directoryId?,contentArtId?,formatId?}],batch?}
//                  (die 3 *Id-Felder sind Video-Kategorisierung, siehe /videocats)
//   POST /ingestb64  wie /ingest, aber Base64-Bilder via Airtable-Content-API
//                  (?quiet=1 = kein Ping) {items:[{b64,filename?,nodeId?,backB64s?,...}],batch?}
//   GET  /probe    Diagnose: Figma-Fetch des Review-Bereichs messen
//   GET  /layout   Diagnose: Bounding-Boxes der Bilder im Bereich
//   GET  /render   Diagnose/Notbehelf: Node-IDs rendern ohne File-Fetch (?ids=a,b,c)
//   GET  /vocab    Models / Expressions / Depictions
//   POST /vocab    neuen Vokabular-Eintrag anlegen  {kind,name,category?}
//   POST /assign   Cluster zuordnen                 {cluster,model,expression,depiction}
//   GET  /queue    offene Assets fuer die App (?reviewer=Name fuer persoenliche Queue)
//   POST /review   ein Einzelbild-Review
//   POST /unreview Review zuruecknehmen {reviewId, recordId?}
//   GET  /rules    Creative-Regeln (Fest + Vorschlag)
//   GET  /failtags alle bekannten Fail-Tag-Optionen pro Achse (+ ranked: zuletzt am haeufigsten gewaehlt zuerst)
//   POST /baseline aktuellen Board-Stand einfrieren (wird vom Sync uebersprungen)
//   GET  /rollup   Trefferquoten pro Entitaet + bestaetigte Kritik-Flags
//   POST /notify   ntfy-Push "X <Format> offen zur Review" fuer JEDES Format {message?}
//                  (Topic app_config.ntfy_topic_<format>, Fallback ntfy_topic; leere Queue = kein Push)
//                  Antwort: notified = ntfy hat WIRKLICH angenommen, push = {ok,status,attempts,topicKey,error?}
//                  ?dry=1   nichts senden, nur Queue-Zahl, Text und benutzten Topic-SCHLUESSEL melden
//                  ?probe=1 real an "<topic>-probe" senden (kein Abonnent bekommt etwas)
//   GET  /videocats        3-stufige Video-Kategorien (Directory->Content-Art->Format)
//                          mit Parent-IDs inline, fuer die Upload-Seite
//   POST /videocats        neue Content-Art oder neues Format anlegen (Selbstbedienung,
//                          kein Redeploy) {kind:"contentArt"|"format", name, parentId}
//   POST /uploadurl?format=video  mintet eine Supabase-Storage Signed-Upload-URL
//                          {filename} -> {path,token,signedUrl} — Browser laedt die
//                          Datei direkt zur signedUrl hoch (PUT), dann /ingest
//   POST /storagegc?format=video  verwaiste Storage-Objekte loeschen (kein Asset zeigt
//                          mehr darauf; juenger als 60 Min bleibt stehen) — ?dry=1 zeigt nur
//
// SONDERFORMAT ?format=artworks (Design-Team-Abstimmung, SCA PRODUCT-LAB):
// KEIN Figma-Sync — bewertet werden ARTWORKS aus dem Airtable-View
// "⭐ 1. Open for ranking (Max/Vuven)". Votes landen in den bestehenden
// Feldern "Max Rank"/"Vuven Rank" (Yes/No). "sketches" ist nur noch ein
// Uebergangs-Alias (entfernen, sobald die echte Sketch-App kommt — der
// Key ist dafuer reserviert). Siehe SK-Block unten:
//   GET  /queue?format=artworks&reviewer=Vuven|Max   offene Artworks
//   POST /review?format=artworks    {recordId,reviewer,verdict,tags?,comment?}
//   POST /unreview?format=artworks  {reviewId}
//   GET  /conflicts?format=artworks Konflikte (Vuven vs. Max) mit beiden Votes,
//                                   inkl. Alt-Splits (beide Ranks gesetzt,
//                                   verschieden, Ergebnis leer) — nur lesen
//   POST /resolve?format=artworks   {recordId,verdict,comment?} Konflikt klaeren
//   GET  /rules?format=artworks     Artwork-Regelkatalog (SKR-xx)
//   GET  /failtags?format=artworks  bekannte Feedback-Tags
//   GET  /probe?format=artworks     Airtable-Zugriff + Queue- und Konflikt-Staende
//   POST /notify?format=artworks    ntfy-Push "X Artworks offen" {message?}
//                                   (ruft der Import-Prozess nach dem Einspielen;
//                                   Topic: app_config.ntfy_topic_artworks)
//   POST /remind?format=artworks    ntfy-Push offene Konflikte, nur wenn > 0
//                                   (?dry=1 zaehlt und formuliert, sendet nicht;
//                                   taeglich via pg_cron, siehe
//                                   supabase/artwork-conflict-reminder.sql)
//   POST /addrule?format=artworks   Regel-Vorschlag programmatisch anlegen
//                                   {regel, quelle?, bereich?, notizen?}

// Nur fuer /uploadurl (Storage Signed-Upload-URL) -- der Rest der Function
// bleibt bei rohem fetch() gegen Airtable/PostgREST, das offizielle SDK ist
// hier die zuverlaessigere Wahl als ein von Hand nachgebauter Storage-Call.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const FIGMA_FILE = "pPSeVQKzDjuHv3Gf8wDp3u";
// Der gesamte Review-Bereich als ein Node (Link von Jonas, 06.08.2026):
// oben AI-Shootings (statics), unten Social Media (Memes, Band photos,
// Branding Shots). Nur DIESER Teilbaum wird geladen (nodes-API) statt des
// ganzen Boards -- Groessenordnungen billiger im Figma-Rate-Budget.
const REVIEW_ROOT = "3156:787";

// Ein Review-Format = eigener Board-Bereich + eigene Airtable-Base + eigene Achsen.
// Neue Formate: Bereich in Figma anlegen (Text-Ueberschrift!), Base klonen, hier eintragen.
type Fmt = {
  base: string; assets: string; reviews: string;
  column: string[];             // Kandidaten fuer die Bereichs-Ueberschrift (lowercase-Match)
  axes: Record<string, string>; // Achse -> Fail-Feld
  prefix: string;               // Asset-ID-Praefix
  label: string;                // Anzeigename fuer Notifications
  figma?: boolean;              // false = kein Board-Gegenstueck (sync/layout/baseline/boardmap lehnen ab). Default true.
  nameField?: string;           // optional: Assets-Feld, in das der Sync den Figma-Node-Namen schreibt (App-Untertitel)
};
// figma:false-Formate haben keinen Board-Bereich — sync/layout/baseline/boardmap
// wuerden sonst mit einem verwirrenden 'Bereich "undefined" nicht gefunden' failen.
function requireFigma(f: Fmt & { key: string }) {
  if (f.figma === false) {
    return json({ error: `format=${f.key} hat keinen Figma-Sync — nutze /ingest oder /ingestb64.` }, 400);
  }
  return null;
}
const FORMATS: Record<string, Fmt> = {
  statics: {
    base: "appKktIMvTU1AqOEN", assets: "tbl2rpHgH2D0hebQ4", reviews: "tbltxjO4jLxWbqTRy",
    column: ["scenes for approval", "ai shooting"],
    axes: { Ausdruck: "Fail Ausdruck", Model: "Fail Model", Produktdarstellung: "Fail Produktdarstellung" },
    prefix: "AST", label: "Shooting-Assets",
  },
  memes: {
    base: "appW9B8mQaT7krmg2", assets: "tblQIYC1QRsU9Xp1r", reviews: "tblHCqfdQ6OzHHCdi",
    column: ["social media assets", "memes"],
    axes: { Witz: "Fail Witz", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "MEM", label: "Memes",
  },
  branding: {
    base: "appPaEX5g0qOOz5L4", assets: "tblN6h6bLwkaGWsUo", reviews: "tblXNaFF8fy5xdugq",
    // "Band photos" ist die aktive Board-Spalte fuer Brand-Imagery (seit 2026-08-19);
    // "branding shots" existiert als leere Spalte weiter und bleibt Fallback-Alias.
    column: ["band photos", "branding shots", "branding"],
    axes: { Vibe: "Fail Vibe", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "BRD", label: "Branding Shots",
  },
  postcards: {
    // Base = Duplikat der Branding-Base ("Creative Review — Postcards",
    // + Attachment-Feld "Back Preview" in Assets). First trial (Brand
    // Campaign Activations > Post Card Campaign) — bewusst rudimentaer.
    base: "appy3ipkgyDgyrHMJ", assets: "tblN6h6bLwkaGWsUo", reviews: "tblXNaFF8fy5xdugq",
    column: ["post card campaign", "postcard"],
    axes: { Vibe: "Fail Vibe", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "PCD", label: "Postcards",
  },
  adcreatives: {
    // Ad Creatives (Paid-Social-Statics, z. B. Evergreen-Sets) seit 2026-12-04.
    // Eigener Board-Bereich "Ad Creatives" ganz unten im Review-Bereich; je Set
    // eine benannte Section (= Cluster). KEINE eigene Base: Tabellen liegen in
    // der Branding-Base, weil das Airtable-PAT pro Base freigeschaltet ist.
    base: "appPaEX5g0qOOz5L4", assets: "tbllxwfE7gr5M1QQk", reviews: "tbl9iP55jOSwYzQpD",
    column: ["ad creatives"],
    axes: { Vibe: "Fail Vibe", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "ADC", label: "Ad Creatives", nameField: "Titel",
  },
  concepts: {
    // Konzepte / Ideen / Entwuerfe (seit 2026-12-04): fruehe Staende, bevor
    // produziert wird. Eigener Board-Bereich "Konzepte / Ideen / Entwürfe"
    // unter den Ad Creatives. Tabellen liegen wie adcreatives in der
    // Branding-Base (Airtable-PAT ist pro Base freigeschaltet).
    base: "appPaEX5g0qOOz5L4", assets: "tblAkjiDzLa7B3gL2", reviews: "tbl27ofpjmKfD285P",
    column: ["konzepte", "concepts"],
    axes: { Idee: "Fail Idee", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "KON", label: "Konzepte", nameField: "Titel",
  },
  bugi: {
    // BUGI-Shooting (seit 2026-12-04): Board-Ueberschrift "BUGI Shooting" in
    // derselben Zeile wie "Post Card Campaign", rechts daneben -> die
    // Sections "BUGI <Datum> - <Nr> <Produkt>" fallen per nearest-heading
    // hierher statt zu den Postcards. Achsen wie statics. Das Shooting vom
    // 25.09. ist durch und am 04.12. vom Board geloescht -- der Reiter ist
    // fuer die naechsten Pakete.
    base: "appPaEX5g0qOOz5L4", assets: "tblRYXUF6G77tskJu", reviews: "tbl44UY2BOvrlZRFU",
    column: ["bugi"],
    axes: { Ausdruck: "Fail Ausdruck", Model: "Fail Model", Produktdarstellung: "Fail Produktdarstellung" },
    prefix: "BUG", label: "BUGI Shooting", nameField: "Titel",
  },
  video: {
    // Eigene Base ("Creative Review — Videos"), manueller Upload durch
    // Flo/Robert -- kein Figma-Board-Bereich, deshalb figma:false und
    // column:[] (wird dank requireFigma() nie ausgewertet). Kategorisierung
    // laeuft NICHT ueber Cluster, sondern ueber die 3-stufigen Link-Felder
    // Directory/Content-Art/Format (siehe /videocats).
    base: "app0okYhD4BJgoEmd", assets: "tblEzH1d4HaLZG1Ou", reviews: "tblmFLgyb01eleis5",
    column: [], figma: false,
    axes: { Vibe: "Fail Vibe", Brand: "Fail Brand", Umsetzung: "Fail Umsetzung" },
    prefix: "VID", label: "Video",
  },
};
// Video-Kategorien: eigene Tabellen in der Video-Base, native Links (keine
// Basis-Grenze zu ueberwinden wie bei Models/Expressions/Depictions -> echte
// Airtable-Links statt Soft-Key-Strings). Hand-gepflegt durch Jonas/Max.
const VIDEOCAT = {
  base: FORMATS.video.base,
  directories: "tblQwBe2dbus0XYji",
  contentArts: "tblQ94rfDyRK3vA7g",
  formats: "tbl8WQ2kIAZO5mTg0",
};
function fmtOf(req: Request): (Fmt & { key: string }) | null {
  const k = new URL(req.url).searchParams.get("format") ?? "statics";
  return FORMATS[k] ? { key: k, ...FORMATS[k] } : null;
}

// Vokabular, Regeln und Rollup leben weiterhin in der Statics-Base.
const BASE = FORMATS.statics.base;
const T = {
  models: "tblRUZ99u9ApeOdMu",
  expressions: "tbl1RQkCERHpz8Nug",
  depictions: "tbly4pX6YMtAfHYyz",
  assets: FORMATS.statics.assets,
  reviews: FORMATS.statics.reviews,
  regeln: "tblZIQ6vTEQGwD2fn",
};

// Figma-Token: app_config-Tabelle (per SQL rotierbar) hat Vorrang vor den
// Env-Secrets FIGMA_TOKEN_II / FIGMA_TOKEN. Cache mit 5-Min-TTL, damit eine
// Rotation auch warme Instanzen ohne Redeploy erreicht.
let FIGMA_TOKEN_CACHE: { v: string; t: number } | null = null;
async function figmaToken(): Promise<string> {
  if (FIGMA_TOKEN_CACHE && Date.now() - FIGMA_TOKEN_CACHE.t < 300_000) return FIGMA_TOKEN_CACHE.v;
  let v = "";
  try {
    const rows = await pg("app_config?key=eq.figma_token&select=value");
    if (rows?.[0]?.value) v = rows[0].value;
  } catch (_e) { /* Fallback auf Env */ }
  if (!v) v = Deno.env.get("FIGMA_TOKEN_II") ?? Deno.env.get("FIGMA_TOKEN") ?? "";
  FIGMA_TOKEN_CACHE = { v, t: Date.now() };
  return v;
}
const AIRTABLE_PAT = Deno.env.get("AIRTABLE_PAT") ?? "";
const REVIEW_KEY = Deno.env.get("REVIEW_KEY") ?? "";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type,x-review-key",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "content-type": "application/json" } });

// ---------- Airtable ----------
async function at(base: string, path: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(`https://api.airtable.com/v0/${base}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const b = await r.json();
  if (!r.ok) throw new Error(`Airtable ${r.status}: ${JSON.stringify(b)}`);
  return b;
}
async function atAll(base: string, table: string, params = ""): Promise<any[]> {
  const out: any[] = [];
  let offset = "";
  do {
    const q = new URLSearchParams(params);
    if (offset) q.set("offset", offset);
    const p = await at(base, `${table}?${q}`);
    out.push(...p.records);
    offset = p.offset ?? "";
  } while (offset);
  return out;
}
async function atCreate(base: string, table: string, rows: any[]): Promise<any[]> {
  const made: any[] = [];
  for (let i = 0; i < rows.length; i += 10) {
    const r = await at(base, table, {
      method: "POST",
      body: JSON.stringify({ records: rows.slice(i, i + 10), typecast: true }),
    });
    made.push(...r.records);
  }
  return made;
}
async function atPatch(base: string, table: string, rows: any[]): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += 10) {
    const r = await at(base, table, {
      method: "PATCH",
      body: JSON.stringify({ records: rows.slice(i, i + 10), typecast: true }),
    });
    n += r.records.length;
  }
  return n;
}

// ---------- Postgres (Baseline + Config via PostgREST) ----------
const SB_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
async function pg(path: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`,
      "content-type": "application/json", Prefer: "resolution=merge-duplicates,return=minimal",
      ...(init.headers ?? {}),
    },
  });
  if (!r.ok) throw new Error(`Postgres ${r.status}: ${await r.text()}`);
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
async function baselineIds(): Promise<Set<string>> {
  const rows = await pg("sync_baseline?select=node_id") ?? [];
  return new Set(rows.map((r: any) => r.node_id));
}

// ---------- Push-Notification (ntfy.sh) ----------
// Handy-Push an alle Abonnenten des geheimen Topics (app_config.ntfy_topic,
// per SQL rotierbar — EIN Topic fuer alle Apps dieses Projekts, Titel/Link
// unterscheiden die Quelle). JSON-Publish, weil Umlaute nicht in HTTP-Header
// duerfen. Ein Notification-Fehler darf den Flow NIE brechen. Kein Review-Key
// im Link — das Topic ist geheim, aber unauthentifiziert!
//
// Rueckgabe seit 08.12.2026: ob ntfy die Nachricht WIRKLICH angenommen hat.
// Vorher wurde die Antwort nie geprueft, /notify meldete immer notified:true,
// auch wenn nichts ankam. topicKey ist der NAME des benutzten app_config-
// Schluessels, nie der Topic-Wert (der ist geheim).
type PushResult = { ok: boolean; status?: number; attempts: number; topicKey?: string; error?: string };
type PushOpts = { title?: string; click?: string; tags?: string[]; topicKey?: string; probe?: boolean };

// Eigene Topics pro App moeglich (z.B. ntfy_topic_artworks — Vuven bekommt
// NUR Artwork-Pings). Fehlt der spezifische Key, Fallback aufs Haupt-Topic.
async function pushTopic(topicKey?: string): Promise<{ topic: string | null; used: string }> {
  const key = topicKey ?? "ntfy_topic";
  let rows = await pg(`app_config?key=eq.${key}&select=value`);
  let topic = rows?.[0]?.value;
  let used = key;
  if (!topic && key !== "ntfy_topic") {
    rows = await pg("app_config?key=eq.ntfy_topic&select=value");
    topic = rows?.[0]?.value;
    used = "ntfy_topic";
  }
  return { topic: topic ? String(topic) : null, used };
}

async function notify(message: string, opts: PushOpts = {}): Promise<PushResult> {
  const res: PushResult = { ok: false, attempts: 0 };
  try {
    const { topic, used } = await pushTopic(opts.topicKey);
    res.topicKey = used;
    if (!topic) {
      res.error = "kein Topic konfiguriert";
      console.log(`[notify] ${res.error} (${used})`);
      return res;
    }
    const body = JSON.stringify({
      // probe: eigenes Topic ohne Abonnenten — prueft den Weg zu ntfy, ohne zu pingen.
      topic: opts.probe ? `${topic}-probe` : topic,
      title: opts.title ?? "Creative Review",
      message,
      click: opts.click ?? "https://scmakinas.github.io/sc-creative-reviews/",
      tags: opts.tags ?? ["framed_picture"],
    });
    // Ein zweiter Versuch nur, wenn er helfen kann: Rate-Limit, Serverfehler, Netz.
    for (let i = 1; i <= 2; i++) {
      res.attempts = i;
      let retry = false;
      try {
        const r = await fetch("https://ntfy.sh", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        res.status = r.status;
        const txt = await r.text().catch(() => "");
        if (r.ok) { res.ok = true; delete res.error; return res; }
        res.error = txt.slice(0, 200) || `HTTP ${r.status}`;
        retry = r.status === 429 || r.status >= 500;
      } catch (e) {
        res.error = String(e).slice(0, 200);
        retry = true;
      }
      if (!retry || i === 2) break;
      await new Promise((ok) => setTimeout(ok, 1500));
    }
    console.log(`[notify] fehlgeschlagen (${used}, ${res.attempts} Versuch(e)): ${res.status ?? "-"} ${res.error ?? ""}`);
  } catch (e) {
    res.error = String(e).slice(0, 200);
    console.log(`[notify] ${res.error}`);
  }
  return res;
}

// ---------- Figma-Cache (Postgres) ----------
// RUNRATE: Figmas 429 gilt pro Figma-USER und trifft auch die billigen
// Endpoints. Deshalb wird JEDE Figma-Antwort gecacht: Board-Baum und
// Image-Fill-Map. Ein Sync-Durchgang ueber alle Formate braucht dann im
// besten Fall NULL Figma-Calls (Cache) und im schlechtesten ZWEI
// (1x nodes + 1x images) — vorher war es 1x nodes + N/40 teure Renders.
async function cacheGet(key: string, maxAgeMs: number): Promise<any | null> {
  try {
    const rows = await pg(`figma_cache?key=eq.${encodeURIComponent(key)}&select=payload,fetched_at`);
    const row = rows?.[0];
    if (!row) return null;
    if (Date.now() - new Date(row.fetched_at).getTime() > maxAgeMs) return null;
    return row.payload;
  } catch (_e) { return null; }
}
async function cacheSet(key: string, payload: any): Promise<void> {
  try {
    await pg("figma_cache", {
      method: "POST",
      body: JSON.stringify([{ key, payload, fetched_at: new Date().toISOString() }]),
    });
  } catch (e) { console.log(`[cache] ${String(e)}`); }
}
// Cache-Alter in Minuten (?cache=N; 0 = frisch erzwingen).
function cacheTtl(req: Request, def = 120): number {
  const v = parseInt(new URL(req.url).searchParams.get("cache") ?? "", 10);
  return (Number.isFinite(v) && v >= 0 ? v : def) * 60_000;
}

// ---------- Figma ----------
async function figma(path: string): Promise<any> {
  const tok = await figmaToken();
  if (!tok) throw new Error("Kein Figma-Token konfiguriert (app_config.figma_token oder Secret).");
  const r = await fetch(`https://api.figma.com/v1/${path}`, { headers: { "X-Figma-Token": tok } });
  if (r.status === 429) {
    throw new Error(
      "Figma 429 Rate-Limit. Gilt pro Figma-USER, nicht pro Token — ein zweites Token " +
      "desselben Accounts hilft NICHT. Abhilfe: (a) frisches Token eines ANDEREN Figma-Accounts " +
      "per SQL in app_config.figma_token (kein Redeploy noetig, 5-Min-Cache), oder (b) warten " +
      "und mit ?cache=… aus dem Postgres-Cache arbeiten, oder (c) POST /ingest ohne Figma nutzen.",
    );
  }
  const b = await r.json();
  if (!r.ok) throw new Error(`Figma ${r.status}: ${JSON.stringify(b)}`);
  return b;
}

// Alle Bild-Fuellungen des Files: EIN billiger Call liefert imageRef -> S3-URL
// fuer ALLE Bilder. Das ersetzt die teuren Render-Calls (images/:key?ids=…),
// die das Rate-Budget verbrannt haben. Ergebnis wird gecacht.
async function imageFills(maxAgeMs = 120 * 60_000): Promise<Record<string, string>> {
  const key = `fills:${FIGMA_FILE}`;
  const hit = await cacheGet(key, maxAgeMs);
  if (hit) return hit as Record<string, string>;
  const r = await figma(`files/${FIGMA_FILE}/images`);
  const map = (r?.meta?.images ?? {}) as Record<string, string>;
  if (Object.keys(map).length) await cacheSet(key, map);
  return map;
}

type N = { id: string; x: number; y: number; w: number; h: number; name: string; section?: string | null; ref?: string | null };

function walk(node: any, texts: any[], imgs: N[], section: string | null = null) {
  const bb = node?.absoluteBoundingBox;
  if (node?.type === "TEXT" && bb) texts.push({ t: String(node.characters ?? ""), x: bb.x, y: bb.y, h: bb.height });
  const isImg = node?.type === "IMAGE" ||
    (Array.isArray(node?.fills) && node.fills.some((f: any) => f?.type === "IMAGE" && f?.visible !== false));
  if (isImg && bb && node.visible !== false) {
    // imageRef = Schluessel in die Image-Fill-Map (siehe imageFills()) — damit
    // kommen wir OHNE Render-Call an die Originaldatei.
    const fill = Array.isArray(node?.fills)
      ? node.fills.find((f: any) => f?.type === "IMAGE" && f?.visible !== false)
      : null;
    imgs.push({ id: node.id, x: bb.x, y: bb.y, w: bb.width, h: bb.height, name: node.name ?? "", section, ref: fill?.imageRef ?? null });
    return; // Kinder eines Bild-Nodes nicht weiter absteigen
  }
  // Szenen-Gruppierung: benannte Sections/Frames/Groups im Board tragen die Struktur.
  const isContainer = node?.type === "SECTION" || node?.type === "FRAME" || node?.type === "GROUP";
  const next = isContainer && node.name ? `${String(node.name)} [${node.id}]` : section;
  for (const c of node?.children ?? []) walk(c, texts, imgs, next);
}

// Union-Find, 2D-Naehe. Kein Edit-Access am Board noetig.
function cluster(nodes: N[], gap: number): N[][] {
  const p = nodes.map((_, i) => i);
  const find = (i: number): number => (p[i] === i ? i : (p[i] = find(p[i])));
  const near = (a: N, b: N) =>
    a.x - (b.x + b.w) < gap && b.x - (a.x + a.w) < gap &&
    a.y - (b.y + b.h) < gap && b.y - (a.y + a.h) < gap;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (near(nodes[i], nodes[j])) p[find(i)] = find(j);
    }
  }
  const g = new Map<number, N[]>();
  nodes.forEach((n, i) => {
    const r = find(i);
    if (!g.has(r)) g.set(r, []);
    g.get(r)!.push(n);
  });
  return [...g.values()].sort((a, b) => {
    const ay = Math.min(...a.map((n) => n.y)), by = Math.min(...b.map((n) => n.y));
    if (Math.abs(ay - by) > 40) return ay - by;
    return Math.min(...a.map((n) => n.x)) - Math.min(...b.map((n) => n.x));
  });
}

// Gemeinsame Vorstufe: Review-Bereich holen, Format-Teilbereich finden, Bilder filtern.
// Board-Layout (Stand 06.08.): EINE Section "Creative Review"; oben "AI Shooting
// Assets for Approval" (Model-Kartei ggf. rechts daneben), weit darunter "Social
// Media Content for Approval" mit Spalten "Memes", "Band photos", "Branding Shots".
function findHead(texts: any[], f: Fmt) {
  return texts.find((t) => {
    const s = String(t.t).trim().toLowerCase();
    return f.column.some((c) => s.includes(c));
  });
}
async function reviewRoot(maxAgeMs = 120 * 60_000): Promise<any | null> {
  const key = `nodes:${FIGMA_FILE}:${REVIEW_ROOT}`;
  const hit = await cacheGet(key, maxAgeMs);
  if (hit) return hit;
  const resp = await figma(`files/${FIGMA_FILE}/nodes?ids=${encodeURIComponent(REVIEW_ROOT)}`);
  const doc = resp?.nodes?.[REVIEW_ROOT]?.document ?? null;
  if (doc) await cacheSet(key, doc);
  return doc;
}
async function boardColumn(f: Fmt, maxAgeMs = 120 * 60_000) {
  const doc = await reviewRoot(maxAgeMs);
  if (!doc) return { error: json({ error: `Review-Bereich ${REVIEW_ROOT} nicht im Board gefunden.` }, 404) };
  const texts: any[] = [], imgs: N[] = [];
  for (const c of doc.children ?? []) walk(c, texts, imgs, null);
  // Nur grosse Texte sind Bereichs-Ueberschriften; kleine Labels zwischen Bildern ignorieren.
  const heads = texts.filter((t) => (t.h ?? 0) >= 500);
  const head = findHead(heads, f);
  if (!head) return { error: json({ error: `Bereich "${f.column[0]}" nicht im Board gefunden.` }, 404) };
  // Ueberschriften derselben ZEILE = konkurrierende Spalten (Model-Kartei neben den
  // Statics; Memes/Band photos/Branding Shots nebeneinander). Jedes Bild gehoert zur
  // NAECHSTGELEGENEN Zeilen-Ueberschrift — Bilder duerfen auch links davon beginnen.
  const rowHeads = heads.filter((t) => Math.abs(t.y - head.y) < 2500);
  // Untere Grenze: naechste Ueberschriften-Zeile unterhalb (z. B. "Social Media
  // Content for Approval" unter den AI-Shootings).
  const below = heads.filter((t) => t.y > head.y + 2500).map((t) => t.y);
  const yMax = below.length ? Math.min(...below) - 20 : Infinity;
  const inCol = imgs.filter((n) => {
    if (n.y <= head.y || n.y >= yMax) return false;
    const cx = n.x + n.w / 2;
    let best = rowHeads[0];
    for (const t of rowHeads) if (Math.abs(cx - t.x) < Math.abs(cx - best.x)) best = t;
    return best === head;
  });
  return { inCol, texts: texts.length, imgs: imgs.length };
}

// ---------- Diagnose ----------
async function probe(req: Request) {
  // War frueher ein stiller Fallback auf statics bei unbekanntem/fehlendem
  // format-Param -- das verschleierte Tippfehler und meldete figma:false-
  // Formate (video) faelschlich als "Bereich nicht gefunden" statt klar
  // abzulehnen. Jetzt explizit wie ueberall sonst.
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const t0 = Date.now();
  const doc = await reviewRoot();
  const fetchMs = Date.now() - t0;
  if (!doc) return json({ error: `Review-Bereich ${REVIEW_ROOT} nicht gefunden.` }, 404);
  const texts: any[] = [], imgs: N[] = [];
  for (const c of doc.children ?? []) walk(c, texts, imgs, null);
  let nodes = 0;
  const count = (n: any) => { nodes++; for (const c of n?.children ?? []) count(c); };
  count(doc);
  const head = findHead(texts.filter((t) => (t.h ?? 0) >= 500), f);
  return json({
    fetchMs,
    approxKB: Math.round(JSON.stringify(doc).length / 1024),
    nodes,
    texts: texts.length,
    images: imgs.length,
    columnFound: !!head,
  });
}

// Diagnose/Notbehelf: rendert gegebene Node-IDs ohne den teuren File-Fetch.
async function render(req: Request) {
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").trim();
  if (!ids) return json({ error: "ids fehlt (?ids=a,b,c)" }, 400);
  const r = await figma(`images/${FIGMA_FILE}?ids=${encodeURIComponent(ids)}&format=jpg&scale=1`);
  return json({ images: r.images ?? {} });
}

async function layout(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const col = await boardColumn(f);
  if ("error" in col) return col.error;
  const rows = col.inCol!
    .sort((a, b) => (Math.abs(a.y - b.y) > 40 ? a.y - b.y : a.x - b.x))
    .map((n) => [n.id, Math.round(n.x), Math.round(n.y), Math.round(n.w), Math.round(n.h), n.section ?? ""]);
  return json({ count: rows.length, columns: "id,x,y,w,h,section", rows });
}

async function sync(req: Request) {
  const t0 = Date.now();
  const mark = (s: string) => console.log(`[sync] ${s} +${Date.now() - t0}ms`);
  const url = new URL(req.url);
  const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get("limit") ?? "40", 10) || 40));
  const gapParam = parseInt(url.searchParams.get("gap") ?? "", 10);

  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const maxAge = cacheTtl(req);
  mark(`format: ${f.key} (cache ${Math.round(maxAge / 60000)} min)`);
  mark("figma fetch start");
  const col = await boardColumn(f, maxAge);
  if ("error" in col) return col.error;
  const inCol = col.inCol!;
  mark(`walked: ${col.texts} texts, ${col.imgs} images, ${inCol.length} in column`);
  return await syncNodes(f, inCol, {
    limit, gapParam, mark,
    force: !!url.searchParams.get("force"),
    urlsFor: async (wanted) => {
      // BILD-URLS: primaer aus der Image-Fill-Map (1 billiger Call, gecacht).
      // Nur Nodes ohne imageRef (z. B. gruppierte Vektoren) gehen noch ueber den
      // teuren Render-Endpoint — das ist der Runrate-Fix.
      const urls: Record<string, string> = {};
      const refById = new Map<string, string | null>();
      for (const n of inCol) refById.set(n.id, n.ref ?? null);
      const fills = await imageFills(maxAge);
      const needRender: string[] = [];
      for (const id of wanted) {
        const ref = refById.get(id) ?? null;
        const u = ref ? fills[ref] : null;
        if (u) urls[id] = u;
        else needRender.push(id);
      }
      mark(`fills: ${Object.keys(urls).length}/${wanted.length} ohne Render geloest`);
      for (let i = 0; i < needRender.length; i += 40) {
        const ids = needRender.slice(i, i + 40).join(",");
        const r = await figma(`images/${FIGMA_FILE}?ids=${encodeURIComponent(ids)}&format=jpg&scale=1`);
        Object.assign(urls, r.images ?? {});
        mark(`rendered ${Math.min(i + 40, needRender.length)}/${needRender.length} (Fallback)`);
      }
      return urls;
    },
  });
}

// Kern des Syncs, unabhaengig davon, WOHER Board-Knoten und Bild-URLs kommen:
// sync() liefert sie ueber die Figma-REST-API (Token), boardsync() bekommt sie
// von aussen (Figma-Anbindung von Claude, kein Token). Gruppierung, Dedupe,
// Baseline, Asset-IDs und Push sind fuer beide Wege identisch.
type SyncOpts = {
  limit: number; gapParam: number; force: boolean;
  mark: (s: string) => void;
  urlsFor: (wanted: string[]) => Promise<Record<string, string>>;
  hasUrl?: (n: N) => boolean;  // gesetzt => Knoten ohne Bild-URL werden NICHT angelegt (kommen beim naechsten Lauf wieder)
  quiet?: boolean;             // kein Handy-Push
  extra?: Record<string, unknown>; // zusaetzliche Felder fuer die Antwort
};
async function syncNodes(f: Fmt & { key: string }, inCol: N[], o: SyncOpts) {
  const { limit, gapParam, mark } = o;
  if (!inCol.length) return json({ created: 0, remaining: 0, note: "Board-Bereich ist leer — nichts zu importieren.", ...(o.extra ?? {}) });

  // 1. Wahl: Board-Struktur (benannte Sections/Frames/Groups) = Szene.
  // Fallback fuer lose Bilder: raeumliches Clustering.
  const bySection = new Map<string, N[]>();
  const loose: N[] = [];
  for (const n of inCol) {
    if (n.section) {
      if (!bySection.has(n.section)) bySection.set(n.section, []);
      bySection.get(n.section)!.push(n);
    } else loose.push(n);
  }
  const hs = inCol.map((n) => n.h).sort((a, b) => a - b);
  const gap = Number.isFinite(gapParam) && gapParam > 0
    ? gapParam
    : Math.max(12, hs[Math.floor(hs.length / 2)] * 0.55);
  const named: { label: string | null; nodes: N[] }[] =
    [...bySection.entries()].map(([label, nodes]) => ({ label: label.replace(/ \[[^\]]+\]$/, ""), nodes }));
  const spatial = loose.length ? cluster(loose, gap).map((nodes) => ({ label: null, nodes })) : [];
  const groups = [...named, ...spatial].sort((a, b) =>
    Math.min(...a.nodes.map((n) => n.y)) - Math.min(...b.nodes.map((n) => n.y)));
  mark(`grouped: ${inCol.length} images -> ${named.length} sections + ${spatial.length} spatial (gap ${Math.round(gap)})`);

  // Postcards-Konvention (Board): pro raeumlicher Gruppe obere Reihe =
  // Vorderseiten, untere Reihe = Rueckseiten. Nur Fronts werden Assets;
  // die Gruppen-Backs haengen als "Back Preview" an jedem Front-Asset
  // (raeumlich naechstes zuerst — Rueckseite ist im Review sekundaer).
  const backsByGroup = new Map<number, N[]>();
  if (f.key === "postcards") {
    groups.forEach((g, gi) => {
      const ys = g.nodes.map((n) => n.y);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      if (maxY - minY < (g.nodes[0]?.h ?? 100) * 0.5) return; // nur eine Reihe
      const split = minY + (maxY - minY) / 2;
      const backs = g.nodes.filter((n) => n.y > split);
      if (backs.length && backs.length < g.nodes.length) {
        backsByGroup.set(gi, backs);
        g.nodes = g.nodes.filter((n) => n.y <= split);
      }
    });
    mark(`postcards: ${[...backsByGroup.values()].flat().length} backs in ${backsByGroup.size} groups`);
  }

  const existing = await atAll(f.base, f.assets, "fields[]=Figma Node ID&fields[]=Asset ID");
  mark(`airtable existing: ${existing.length} assets`);
  // DUPE-GUARD: Assets ohne Node-ID (PDF-/URL-Ingest) kann der Node-ID-Dedup
  // nicht erkennen — ein Sync wuerde sie doppelt anlegen. Erst Reconcile
  // (GET /boardmap + POST /setnodes); bewusstes Ueberstimmen mit ?force=1.
  const ohneId = existing.filter((r) => !r.fields["Figma Node ID"]).length;
  if (ohneId > 0 && !o.force) {
    return json({
      error: `${ohneId} ${f.label}-Assets ohne Figma Node ID — sync wuerde Duplikate anlegen. ` +
        `Erst Reconcile (GET /boardmap + POST /setnodes), oder bewusst ?force=1 setzen.`,
    }, 409);
  }
  const seen = new Set(existing.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  // Baseline: Board-Stand, der bewusst NICHT importiert wird (bereits via Slack
  // gefeedbackt). Nur Neues nach der Baseline landet in der App.
  const base = await baselineIds();
  base.forEach((id) => seen.add(id));
  mark(`baseline: ${base.size} nodes ausgeschlossen`);
  let seq = existing.reduce((m, r) => {
    const k = parseInt(String(r.fields["Asset ID"] ?? "").split("-")[1] ?? "0", 10);
    return Number.isFinite(k) && k > m ? k : m;
  }, 0);

  const batch = `${new Date().toISOString().slice(0, 10)}-A`;
  const rows: any[] = [];
  const wanted: string[] = [];
  let remaining = 0;
  let ohneBild = 0;
  groups.forEach((g, gi) => {
    const cl = g.label ?? `CL-${String(gi + 1).padStart(2, "0")}`;
    const boardY = Math.round(Math.min(...g.nodes.map((n) => n.y)));
    g.nodes.sort((a, b) => (Math.abs(a.y - b.y) > 20 ? a.y - b.y : a.x - b.x))
      .forEach((n, k) => {
        if (seen.has(n.id)) return;
        if (o.hasUrl && !o.hasUrl(n)) { ohneBild++; return; }
        if (rows.length >= limit) { remaining++; return; }
        wanted.push(n.id);
        rows.push({
          node: n.id, gi, cx: n.x + n.w / 2,
          fields: {
            "Asset ID": `${f.prefix}-${String(++seq).padStart(4, "0")}`,
            "Figma Node ID": n.id,
            "Figma Link": `https://www.figma.com/board/${FIGMA_FILE}?node-id=${n.id.replace(":", "-")}`,
            Cluster: cl,
            "Board Y": boardY,
            Position: k + 1,
            Batch: batch,
            Status: "Queued",
            "Pulled at": new Date().toISOString(),
            ...(f.nameField && n.name ? { [f.nameField]: String(n.name).slice(0, 200) } : {}),
          },
        });
      });
  });
  if (!rows.length) return json({ created: 0, remaining, clusters: groups.length, note: "Nichts Neues.", ...(ohneBild ? { ohneBild } : {}), ...(o.extra ?? {}) });

  // Rueckseiten der betroffenen Gruppen mitrendern (werden KEINE eigenen Assets).
  if (backsByGroup.size) {
    const backIds = new Set<string>();
    for (const r of rows) for (const n of backsByGroup.get(r.gi) ?? []) backIds.add(n.id);
    wanted.push(...backIds);
  }

  const urls = await o.urlsFor(wanted);
  const payload = rows.map((r) => {
    const u = urls[r.node];
    const backs = (backsByGroup.get(r.gi) ?? [])
      .slice()
      .sort((a, b) => Math.abs(a.x + a.w / 2 - r.cx) - Math.abs(b.x + b.w / 2 - r.cx))
      .map((n) => urls[n.id]).filter(Boolean).map((u2) => ({ url: u2 }));
    return { fields: {
      ...r.fields,
      ...(u ? { Preview: [{ url: u }] } : {}),
      ...(backs.length ? { "Back Preview": backs } : {}),
    } };
  });

  const made = await atCreate(f.base, f.assets, payload);
  mark(`airtable created: ${made.length}`);
  // Handy-Push an die Reviewer, sobald neue Assets in der Queue liegen.
  const push = made.length && !o.quiet ? await notify(`${f.label}: ${made.length} neu im Review`) : null;
  return json({
    created: made.length,
    expected: payload.length,
    ...(push ? { push } : {}),
    remaining,
    ...(ohneBild ? { ohneBild } : {}),
    ...(o.extra ?? {}),
    ids: made.map((r: any) => r?.fields?.["Asset ID"]).filter(Boolean),
    clusters: groups.length,
    gap: Math.round(gap),
    batch,
    ...(made.length !== payload.length ? { warning: "Weniger Records als erwartet — Base pruefen." } : {}),
  });
}

// ---------- Sync OHNE Figma-Token ----------
// Figma-PATs laufen seit Juli 2025 nach spaetestens 90 Tagen ab, dazu kommen
// die 429-Sperren pro Figma-User. Dieser Weg braucht beides nicht: Claude
// liest das Board ueber die Figma-Anbindung (MCP) und reicht nur das Noetige
// herein. Ablauf (Details + Plugin-Skripte im Skill creative-review-sync):
//   1. GET  /boardspec            -> Bereichs-Ueberschriften je Format
//   2. Plugin "scan"              -> Bild-Node-IDs je Format-Bereich
//   3. POST /pending              -> welche davon sind neu (nicht importiert, nicht gebaselined)
//   4. Plugin "prepare"           -> Geometrie der neuen Knoten + temporaere Sammel-Sections
//   5. download_assets je Section -> Original-Bilder als kurzlebige URLs
//   6. POST /boardsync?format=…   -> legt die Assets an (gleicher Kern wie /sync)
//   7. Plugin "cleanup"           -> temporaere Sections wieder entfernen
const MCP_ASSET = "https://www.figma.com/api/mcp/asset/";

function boardspec() {
  const formats: Record<string, { column: string[]; names: boolean }> = {};
  for (const [k, f] of Object.entries(FORMATS)) {
    if (f.figma === false) continue;
    formats[k] = { column: f.column, names: !!f.nameField };
  }
  return json({ file: FIGMA_FILE, root: REVIEW_ROOT, minHeadingHeight: 500, rowTolerance: 2500, formats });
}

// Body: {formats: {statics: ["1:2","3:4"] | "1:2 3:4", ...}}
async function pending(req: Request) {
  const b = await req.json().catch(() => ({}));
  const inF = (b?.formats ?? {}) as Record<string, unknown>;
  const keys = Object.keys(inF);
  if (!keys.length) return json({ error: "formats fehlt: {statics:[nodeId,…], …}" }, 400);
  const base = await baselineIds();
  const out: Record<string, string[]> = {};
  const info: Record<string, unknown> = {};
  await Promise.all(keys.map(async (k) => {
    const f = FORMATS[k];
    if (!f || f.figma === false) { info[k] = { error: "unbekanntes oder nicht board-basiertes format" }; return; }
    const raw = inF[k];
    const ids = (Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[\s,;]+/))
      .map((x) => x.trim()).filter(Boolean);
    const existing = await atAll(f.base, f.assets, "fields[]=Figma Node ID");
    const seen = new Set(existing.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
    const ohneNodeId = existing.length - existing.filter((r) => r.fields["Figma Node ID"]).length;
    let pend = ids.filter((id) => !seen.has(id) && !base.has(id));
    // Postcards: Rueckseiten werden nie eigene Assets und waeren sonst ewig "neu".
    // Die Front/Back-Paarung braucht ausserdem die ganze Gruppe -> nur melden,
    // wenn wirklich eine noch nicht importierte Vorderseite dabei sein kann,
    // dann aber den ganzen Bereich (boardsync dedupliziert selbst).
    if (k === "postcards" && pend.length) pend = ids;
    out[k] = pend;
    info[k] = {
      board: ids.length,
      importiert: ids.filter((id) => seen.has(id)).length,
      baseline: ids.filter((id) => !seen.has(id) && base.has(id)).length,
      neu: pend.length,
      ...(ohneNodeId ? { ohneNodeId } : {}),
    };
  }));
  return json({ pending: out, info });
}

// Body: {sections:["Name [id]",…], nodes:[[id,x,y,w,h,sectionIdx|null,ref,name?],…],
//        urls:{ref: "<asset-uuid>" | "https://www.figma.com/api/mcp/asset/<uuid>"}}
// ref = beliebiger Schluessel, der Knoten und Bild verbindet (Praefix des imageHash).
// ?limit (Default 200), ?quiet=1 (kein Push), ?force=1 (Dupe-Guard ueberstimmen), ?gap
async function boardsync(req: Request) {
  const t0 = Date.now();
  const mark = (s: string) => console.log(`[boardsync] ${s} +${Date.now() - t0}ms`);
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const url = new URL(req.url);
  const b = await req.json().catch(() => ({}));
  const sections: string[] = Array.isArray(b?.sections) ? b.sections.map(String) : [];
  const rawNodes: unknown[] = Array.isArray(b?.nodes) ? b.nodes : [];
  if (!rawNodes.length) return json({ error: "nodes fehlt: [[id,x,y,w,h,sectionIdx|null,ref,name?],…]" }, 400);
  const inCol: N[] = [];
  for (const r of rawNodes) {
    const [id, x, y, w, h, sIdx, ref, name] = (Array.isArray(r) ? r : []) as any[];
    if (!id || ![x, y, w, h].every((v) => Number.isFinite(Number(v)))) {
      return json({ error: `ungueltige Node-Zeile: ${JSON.stringify(r).slice(0, 160)}` }, 400);
    }
    const sec = sIdx === null || sIdx === undefined || sIdx === "" ? null : (sections[Number(sIdx)] ?? null);
    inCol.push({
      id: String(id), x: Number(x), y: Number(y), w: Number(w), h: Number(h),
      name: String(name ?? ""), section: sec, ref: ref ? String(ref) : null,
    });
  }
  // Nur Asset-URLs der Figma-Anbindung zulassen (kein beliebiger Fetch-Proxy).
  const urlByRef: Record<string, string> = {};
  const abgelehnt: string[] = [];
  for (const [ref, v] of Object.entries((b?.urls ?? {}) as Record<string, unknown>)) {
    const raw = String(v ?? "").trim();
    const m = raw.match(/^(?:https:\/\/www\.figma\.com\/api\/mcp\/asset\/)?([0-9a-fA-F-]{36})(?:\.[a-z0-9]+)?$/);
    if (m) urlByRef[ref] = MCP_ASSET + m[1];
    else abgelehnt.push(ref);
  }
  // Jede URL kurz pruefen: Tippfehler in einer UUID wuerden sonst ein Asset ohne
  // Vorschaubild erzeugen (Airtable verwirft fehlgeschlagene Attachments stumm).
  const ok = new Set<string>();
  const refs = Object.keys(urlByRef);
  for (let i = 0; i < refs.length; i += 8) {
    await Promise.all(refs.slice(i, i + 8).map(async (ref) => {
      try {
        const r = await fetch(urlByRef[ref], { headers: { Range: "bytes=0-0" } });
        const ct = r.headers.get("content-type") ?? "";
        if (r.ok && ct.startsWith("image/")) ok.add(ref);
        await r.body?.cancel();
      } catch (_e) { /* zaehlt als nicht erreichbar */ }
    }));
  }
  const kaputt = refs.filter((ref) => !ok.has(ref));
  mark(`${inCol.length} nodes, urls ok ${ok.size}/${refs.length}`);
  const limit = Math.max(1, Math.min(200, parseInt(url.searchParams.get("limit") ?? "200", 10) || 200));
  const gapParam = parseInt(url.searchParams.get("gap") ?? "", 10);
  return await syncNodes(f, inCol, {
    limit, gapParam, mark,
    force: !!url.searchParams.get("force"),
    quiet: !!url.searchParams.get("quiet"),
    hasUrl: (n) => !!n.ref && ok.has(n.ref),
    urlsFor: async (wanted) => {
      const byId = new Map(inCol.map((n) => [n.id, n.ref ?? null] as const));
      const urls: Record<string, string> = {};
      for (const id of wanted) {
        const ref = byId.get(id);
        if (ref && ok.has(ref)) urls[id] = urlByRef[ref];
      }
      return urls;
    },
    extra: {
      weg: "boardsync",
      urlsOk: ok.size,
      ...(kaputt.length ? { urlsNichtErreichbar: kaputt } : {}),
      ...(abgelehnt.length ? { urlsAbgelehnt: abgelehnt } : {}),
    },
  });
}

// Alle Formate in EINEM Durchgang. Dank Cache kostet das insgesamt maximal
// zwei Figma-Calls (Baum + Fill-Map) statt einem Satz pro Format.
async function syncAll(req: Request) {
  const url = new URL(req.url);
  const out: Record<string, any> = {};
  let created = 0;
  for (const key of Object.keys(FORMATS)) {
    if (FORMATS[key].figma === false) continue; // z.B. video -- kein Board-Bereich, ewiger Error waere nur Rauschen
    const u = new URL(url.toString());
    u.searchParams.set("format", key);
    try {
      const r = await sync(new Request(u.toString(), { method: "POST", headers: req.headers }));
      const b = await r.json();
      out[key] = b;
      created += Number(b?.created ?? 0);
    } catch (e) {
      out[key] = { error: String(e) };
    }
  }
  return json({ createdTotal: created, formate: out });
}

// NOTFALLPFAD OHNE FIGMA: Bild-URLs kommen von aussen (z. B. aus der
// Figma-Desktop-Session via MCP). Damit laesst sich die Queue auch dann
// fuellen, wenn das Figma-Rate-Budget des Accounts blockiert ist.
// Body: {items:[{url, nodeId?, backUrls?, cluster?, position?}], batch?}
async function ingest(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const b = await req.json().catch(() => ({}));
  const items = Array.isArray(b?.items) ? b.items : [];
  if (!items.length) {
    return json({ error: "items fehlt: [{url, nodeId?, backUrls?, cluster?, position?}]" }, 400);
  }
  const existing = await atAll(f.base, f.assets, "fields[]=Figma Node ID&fields[]=Asset ID");
  const seen = new Set(existing.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  let seq = existing.reduce((m, r) => {
    const k = parseInt(String(r.fields["Asset ID"] ?? "").split("-")[1] ?? "0", 10);
    return Number.isFinite(k) && k > m ? k : m;
  }, 0);
  const batch = String(b?.batch ?? "").trim() || `${new Date().toISOString().slice(0, 10)}-INGEST`;
  const rows: any[] = [];
  for (const it of items) {
    const u = String(it?.url ?? "").trim();
    if (!u) continue;
    const nodeId = String(it?.nodeId ?? "").trim();
    if (nodeId && seen.has(nodeId)) continue;
    if (nodeId) seen.add(nodeId);
    const backs = (Array.isArray(it?.backUrls) ? it.backUrls : [])
      .filter(Boolean).map((x: any) => ({ url: String(x) }));
    rows.push({ fields: {
      "Asset ID": `${f.prefix}-${String(++seq).padStart(4, "0")}`,
      ...(nodeId ? {
        "Figma Node ID": nodeId,
        "Figma Link": `https://www.figma.com/board/${FIGMA_FILE}?node-id=${nodeId.replace(":", "-")}`,
      } : {}),
      Cluster: String(it?.cluster ?? "CL-01"),
      ...(Number.isFinite(Number(it?.position)) ? { Position: Number(it.position) } : {}),
      Batch: batch,
      Status: "Queued",
      "Pulled at": new Date().toISOString(),
      Preview: [{ url: u }],
      ...(backs.length ? { "Back Preview": backs } : {}),
      // Video-Kategorisierung (3-stufig, siehe /videocats) — Link-Felder,
      // je eine Record-ID. Bei anderen Formaten schlicht ungenutzt.
      ...(it?.directoryId ? { Directory: [String(it.directoryId)] } : {}),
      ...(it?.contentArtId ? { "Content-Art": [String(it.contentArtId)] } : {}),
      ...(it?.formatId ? { Format: [String(it.formatId)] } : {}),
      // Kanonischer Verweis auf das Storage-Objekt (Bucket-Pfad). Airtable holt
      // das Preview asynchron und laesst es bei Fetch-Fehlern stumm weg -- ueber
      // diesen Pfad bleibt das Video trotzdem auffindbar (queue-Fallback, /storagegc).
      ...(it?.storagePath ? { "Storage-Pfad": String(it.storagePath) } : {}),
    } });
  }
  if (!rows.length) return json({ created: 0, skipped: items.length, note: "Alles bereits vorhanden." });
  const made = await atCreate(f.base, f.assets, rows);
  const push = made.length ? await notify(`${f.label}: ${made.length} neu im Review`) : null;
  return json({ created: made.length, skipped: items.length - rows.length, batch, ...(push ? { push } : {}) });
}

// Diagnose OHNE Figma: was liegt in Airtable, was fehlt gegenueber dem
// zuletzt gecachten Board-Stand? Beantwortet "sind alle Creatives drin?"
// auch dann, wenn das Figma-Budget blockiert ist.
async function imported(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const recs = await atAll(f.base, f.assets, "fields[]=Figma Node ID&fields[]=Asset ID&fields[]=Batch&fields[]=Status&fields[]=Position");
  const ids = new Set(recs.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  const byBatch: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const r of recs) {
    const b = String(r.fields["Batch"] ?? "—"); byBatch[b] = (byBatch[b] ?? 0) + 1;
    const st = String(r.fields["Status"] ?? "—"); byStatus[st] = (byStatus[st] ?? 0) + 1;
  }
  // Board-Vergleich nur, wenn ein Cache existiert (kein Figma-Call!).
  let board: any = { cached: false };
  const doc = await cacheGet(`nodes:${FIGMA_FILE}:${REVIEW_ROOT}`, 7 * 24 * 60 * 60_000);
  if (doc) {
    const texts: any[] = [], imgs: N[] = [];
    for (const c of doc.children ?? []) walk(c, texts, imgs, null);
    const heads = texts.filter((t) => (t.h ?? 0) >= 500);
    const head = findHead(heads, f);
    if (head) {
      const rowHeads = heads.filter((t) => Math.abs(t.y - head.y) < 2500);
      const below = heads.filter((t) => t.y > head.y + 2500).map((t) => t.y);
      const yMax = below.length ? Math.min(...below) - 20 : Infinity;
      const inCol = imgs.filter((n) => {
        if (n.y <= head.y || n.y >= yMax) return false;
        const cx = n.x + n.w / 2;
        let best = rowHeads[0];
        for (const t of rowHeads) if (Math.abs(cx - t.x) < Math.abs(cx - best.x)) best = t;
        return best === head;
      });
      const missing = inCol.filter((n) => !ids.has(n.id));
      board = {
        cached: true,
        imBereich: inCol.length,
        fehlen: missing.length,
        fehlendeNodes: missing.slice(0, 250).map((n) => n.id),
        mitImageRef: missing.filter((n) => n.ref).length,
      };
    } else board = { cached: true, error: `Bereich "${f.column[0]}" im Cache nicht gefunden` };
  }
  const withRecords = new URL(req.url).searchParams.get("records") === "1";
  return json({
    format: f.key, inAirtable: recs.length, byBatch, byStatus, board,
    ...(withRecords ? { records: recs.map((r) => ({
      assetId: r.fields["Asset ID"] ?? null, nodeId: r.fields["Figma Node ID"] ?? null,
      batch: r.fields["Batch"] ?? null, position: r.fields["Position"] ?? null,
    })) } : {}),
  });
}

// Attachment direkt hochladen (Airtable Content-API, max ~5MB pro Datei).
async function atUpload(base: string, rec: string, field: string, b64: string, filename: string) {
  const r = await fetch(
    `https://content.airtable.com/v0/${base}/${rec}/${encodeURIComponent(field)}/uploadAttachment`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, "Content-Type": "application/json" },
      body: JSON.stringify({ contentType: "image/jpeg", file: b64, filename }),
    },
  );
  if (!r.ok) throw new Error(`Airtable upload ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

// NOTFALLPFAD 2 OHNE FIGMA UND OHNE OEFFENTLICHE URLS: Bilder kommen als
// Base64 im Body (z. B. aus einem PDF-Export des Boards gerendert) und gehen
// via Content-API in die Attachment-Felder. ?quiet=1 unterdrueckt den Ping,
// damit Chunk-Uploads nicht pro Aufruf benachrichtigen.
// Body: {items:[{b64, filename?, nodeId?, backB64s?:[{b64,filename?}], cluster?, position?}], batch?}
async function ingestB64(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const quiet = new URL(req.url).searchParams.get("quiet") === "1";
  const b = await req.json().catch(() => ({}));
  const items = Array.isArray(b?.items) ? b.items : [];
  if (!items.length) return json({ error: "items fehlt" }, 400);
  const existing = await atAll(f.base, f.assets, "fields%5B%5D=Asset%20ID&fields%5B%5D=Figma%20Node%20ID");
  const seen = new Set(existing.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  let seq = existing.reduce((m, r) => {
    const k = parseInt(String(r.fields["Asset ID"] ?? "").split("-")[1] ?? "0", 10);
    return Number.isFinite(k) && k > m ? k : m;
  }, 0);
  const batch = String(b?.batch ?? "").trim() || `${new Date().toISOString().slice(0, 10)}-B64`;
  const out: any[] = [];
  for (const it of items) {
    const nodeId = String(it?.nodeId ?? "").trim();
    if (nodeId && seen.has(nodeId)) { out.push({ skipped: nodeId }); continue; }
    if (nodeId) seen.add(nodeId);
    const fields: Record<string, unknown> = {
      "Asset ID": `${f.prefix}-${String(++seq).padStart(4, "0")}`,
      ...(nodeId ? {
        "Figma Node ID": nodeId,
        "Figma Link": `https://www.figma.com/board/${FIGMA_FILE}?node-id=${nodeId.replace(":", "-")}`,
      } : {}),
      Cluster: String(it?.cluster ?? "CL-01"),
      ...(Number.isFinite(Number(it?.position)) ? { Position: Number(it.position) } : {}),
      Batch: batch,
      Status: "Queued",
      "Pulled at": new Date().toISOString(),
    };
    try {
      const made = await atCreate(f.base, f.assets, [{ fields }]);
      const rec = made[0]?.id;
      if (!rec) { out.push({ error: "create lieferte keinen Record" }); seq--; continue; }
      await atUpload(f.base, rec, "Preview", String(it.b64 ?? ""), String(it?.filename ?? "asset.jpg"));
      const backs = Array.isArray(it?.backB64s) ? it.backB64s : [];
      for (let i = 0; i < backs.length; i++) {
        await atUpload(f.base, rec, "Back Preview", String(backs[i]?.b64 ?? backs[i] ?? ""), String(backs[i]?.filename ?? `back${i + 1}.jpg`));
      }
      out.push({ created: fields["Asset ID"], rec });
    } catch (e) { out.push({ error: String(e).slice(0, 300) }); }
  }
  const created = out.filter((o) => o.created).length;
  const push = created && !quiet ? await notify(`${f.label}: ${created} neu im Review`) : null;
  return json({ created, results: out, batch, ...(push ? { push } : {}) });
}

// Reconcile-Hilfen: /boardmap liefert die Bild-Nodes einer Board-Spalte samt
// Original-URL (Fill-Map, gecacht) — damit kann ein lokaler Abgleich Assets
// ohne Node-ID per Bild-Hash zuordnen. /setnodes traegt die IDs dann nach.
async function boardmap(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const maxAge = cacheTtl(req);
  const col = await boardColumn(f, maxAge);
  if ("error" in col) return col.error;
  const fills = await imageFills(maxAge);
  return json({
    format: f.key,
    images: (col.inCol ?? []).map((n) => ({
      nodeId: n.id, x: n.x, y: n.y, w: n.w, h: n.h,
      url: n.ref ? fills[n.ref] ?? null : null,
    })),
  });
}

// Body: {items:[{assetId:"AST-0262", nodeId:"3253:800"}]} — patcht nur Records,
// die noch KEINE Node-ID haben; bereits vergebene Node-IDs werden uebersprungen.
async function setNodes(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const b = await req.json().catch(() => ({}));
  const items = Array.isArray(b?.items) ? b.items : [];
  if (!items.length) return json({ error: "items fehlt: [{assetId,nodeId}]" }, 400);
  const recs = await atAll(f.base, f.assets, "fields[]=Figma Node ID&fields[]=Asset ID");
  const byAid = new Map(recs.map((r) => [r.fields["Asset ID"], r]));
  const taken = new Set(recs.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  const updates: any[] = [];
  for (const it of items) {
    const r = byAid.get(String(it?.assetId ?? ""));
    const nid = String(it?.nodeId ?? "").trim();
    if (!r || !nid || r.fields["Figma Node ID"] || taken.has(nid)) continue;
    taken.add(nid);
    updates.push({ id: r.id, fields: {
      "Figma Node ID": nid,
      "Figma Link": `https://www.figma.com/board/${FIGMA_FILE}?node-id=${nid.replace(":", "-")}`,
    } });
  }
  let n = 0;
  for (let i = 0; i < updates.length; i += 10) n += await atPatch(f.base, f.assets, updates.slice(i, i + 10));
  return json({ patched: n, uebersprungen: items.length - updates.length });
}

// ---------- Video-Kategorien (3-stufig: Directory -> Content-Art -> Format) ----------
// Fuer die Video-Upload-Seite: ein Fetch liefert alle 3 Ebenen mit Parent-IDs,
// damit das Frontend kaskadierende <select>s bauen kann. Jonas/Max pflegen die
// Listen direkt in Airtable -- neue Werte brauchen keinen Redeploy.
async function videoCategories() {
  const [dirs, cas, fmts] = await Promise.all([
    atAll(VIDEOCAT.base, VIDEOCAT.directories),
    atAll(VIDEOCAT.base, VIDEOCAT.contentArts),
    atAll(VIDEOCAT.base, VIDEOCAT.formats),
  ]);
  return json({
    directories: dirs.map((r) => ({ id: r.id, name: r.fields["Name"] ?? "" })),
    contentArts: cas.map((r) => ({
      id: r.id, name: r.fields["Name"] ?? "", directoryId: r.fields["Directory"]?.[0] ?? null,
    })),
    formats: fmts.map((r) => ({
      id: r.id, name: r.fields["Name"] ?? "", contentArtId: r.fields["Content-Art"]?.[0] ?? null,
    })),
  });
}

// Selbstbedienung fuer Flo/Robert direkt auf der Upload-Seite: eine neue
// Content-Art oder ein neues Format anlegen, ohne vorher in Airtable
// vorbeizuschauen -- gleiches Prinzip wie die "eigener Grund als neuer Tag"-
// Funktion bei den Fail-Tags. Body: {kind:"contentArt"|"format", name, parentId}.
async function videoCategoryAdd(req: Request) {
  const b = await req.json().catch(() => ({}));
  const kind = String(b?.kind ?? "");
  const name = String(b?.name ?? "").trim();
  const parentId = String(b?.parentId ?? "").trim();
  if (!name) return json({ error: "name fehlt" }, 400);
  if (!parentId) return json({ error: "parentId fehlt" }, 400);
  if (kind === "contentArt") {
    const made = await atCreate(VIDEOCAT.base, VIDEOCAT.contentArts, [{ fields: {
      Name: name, Directory: [parentId],
    } }]);
    return json({ id: made[0].id, name, directoryId: parentId });
  }
  if (kind === "format") {
    const made = await atCreate(VIDEOCAT.base, VIDEOCAT.formats, [{ fields: {
      Name: name, "Content-Art": [parentId],
    } }]);
    return json({ id: made[0].id, name, contentArtId: parentId });
  }
  return json({ error: "kind muss contentArt|format sein" }, 400);
}

// ---------- Video-Upload: Signed URL (Supabase Storage) ----------
// Mintet server-seitig (Service-Role, umgeht RLS ohnehin) eine Signed-Upload-
// URL -- laut Supabase-Doku "ohne weitere Authentifizierung" nutzbar, der
// Token IST die Autorisierung, keine zusaetzliche RLS-Policy noetig. Der
// Browser laedt danach die Datei direkt zur signedUrl hoch (PUT); die Bytes
// laufen NIE durch diese Edge Function (150s-Idle-Timeout waere fuer Video
// riskant). Body: {filename}.
async function uploadUrl(req: Request) {
  const f = fmtOf(req);
  if (!f || f.key !== "video") return json({ error: "nur format=video unterstuetzt" }, 400);
  const b = await req.json().catch(() => ({}));
  const filename = String(b?.filename ?? "").trim();
  if (!filename) return json({ error: "filename fehlt" }, 400);
  const ext = (filename.split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
  const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;
  const sb = createClient(SB_URL, SB_KEY);
  const { data, error } = await sb.storage.from("video-uploads").createSignedUploadUrl(path);
  if (error) return json({ error: `Supabase Storage: ${String(error.message ?? error)}` }, 500);
  return json({ path: data.path, token: data.token, signedUrl: data.signedUrl });
}

// ---------- Video-Storage: verwaiste Objekte loeschen ----------
// Loescht Objekte im Bucket video-uploads, auf die kein Asset mehr zeigt
// (Asset geloescht/Test, Datei blieb liegen). Verknuepfung Asset -> Objekt
// laeuft ueber den Dateinamen: /ingest gibt Airtable die Storage-URL, Airtable
// rehostet und uebernimmt das letzte URL-Segment (uuid.ext) als Attachment-
// Dateinamen — ein Basename-Abgleich reicht also. Schutz: Objekte juenger als
// 60 Min bleiben stehen (Upload laeuft, /ingest folgt Sekunden spaeter).
// Absichtlich NUR Orphans loeschbar — die Route haengt am geteilten Key aus
// video/index.html, referenzierte Videos kann sie nicht anfassen. ?dry=1 zeigt nur.
const VIDEO_BUCKET = "video-uploads";
function storageUrl(r: any): string | null {
  const p = String(r?.fields?.["Storage-Pfad"] ?? "").trim();
  return p ? `${SB_URL}/storage/v1/object/public/${VIDEO_BUCKET}/${p}` : null;
}
async function storageGc(req: Request) {
  const f = fmtOf(req);
  if (!f || f.key !== "video") return json({ error: "nur format=video unterstuetzt" }, 400);
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  const assets = await atAll(f.base, f.assets, "fields[]=Preview&fields[]=Storage-Pfad");
  // Drei Verweise zaehlen: Attachment-Dateiname (fertig verarbeitet), rohe
  // Attachment-URL (Airtable laedt noch) und Storage-Pfad -- der ist der EINZIGE
  // Verweis, wenn Airtable den Fetch stumm verworfen hat (passiert, s. VID-0012).
  const referenced = new Set<string>();
  for (const r of assets) {
    const sp = String(r.fields["Storage-Pfad"] ?? "").trim();
    if (sp) referenced.add(sp.split("/").pop() ?? sp);
    for (const a of r.fields["Preview"] ?? []) {
      if (a?.filename) referenced.add(String(a.filename));
      const m = String(a?.url ?? "").match(/\/video-uploads\/(?:[^/]+\/)*([^/?#]+)/);
      if (m) referenced.add(m[1]);
    }
  }
  const bucket = createClient(SB_URL, SB_KEY).storage.from(VIDEO_BUCKET);
  const listAll = async (prefix: string) => {
    const out: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await bucket.list(prefix, { limit: 1000, offset });
      if (error) throw new Error(`Storage list "${prefix}": ${error.message}`);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return out;
  };
  // Objekte liegen unter Datums-Ordnern (YYYY-MM-DD/uuid.ext); Ordner-Eintraege haben id=null.
  const files: { path: string; size: number; created: string }[] = [];
  for (const e of await listAll("")) {
    if (e.id === null) {
      for (const x of await listAll(e.name)) {
        if (x.id !== null) files.push({ path: `${e.name}/${x.name}`, size: Number(x.metadata?.size ?? 0), created: x.created_at ?? "" });
      }
    } else {
      files.push({ path: e.name, size: Number(e.metadata?.size ?? 0), created: e.created_at ?? "" });
    }
  }
  const cutoff = Date.now() - 60 * 60_000;
  const recent: string[] = [];
  const orphans: typeof files = [];
  let kept = 0;
  for (const x of files) {
    if (referenced.has(x.path.split("/").pop() ?? x.path)) kept++;
    else if (x.created && Date.parse(x.created) > cutoff) recent.push(x.path);
    else orphans.push(x);
  }
  // Selbstheilung: Assets ohne Storage-Pfad (Altbestand, oder /ingest ohne
  // storagePath) bekommen ihn nachgetragen, sobald ihr Attachment-Dateiname
  // bzw. die rohe Attachment-URL zu einem Bucket-Objekt passt.
  const byBase = new Map(files.map((x) => [x.path.split("/").pop() ?? x.path, x.path]));
  const backfill: any[] = [];
  for (const r of assets) {
    if (String(r.fields["Storage-Pfad"] ?? "").trim()) continue;
    for (const a of r.fields["Preview"] ?? []) {
      const base = a?.filename || String(a?.url ?? "").match(/\/video-uploads\/(?:[^/]+\/)*([^/?#]+)/)?.[1];
      const p = base ? byBase.get(String(base)) : undefined;
      if (p) { backfill.push({ id: r.id, fields: { "Storage-Pfad": p } }); break; }
    }
  }
  if (!dry) {
    if (backfill.length) await atPatch(f.base, f.assets, backfill);
    for (let i = 0; i < orphans.length; i += 100) {
      const { error } = await bucket.remove(orphans.slice(i, i + 100).map((x) => x.path));
      if (error) throw new Error(`Storage remove: ${error.message}`);
    }
  }
  const mb = (n: number) => Math.round(n / 1048576 * 10) / 10;
  return json({
    dry, scanned: files.length, referenced: kept, recentSkipped: recent,
    [dry ? "wouldBackfill" : "backfilled"]: backfill.length,
    [dry ? "wouldDelete" : "deleted"]: orphans.map((x) => ({ path: x.path, mb: mb(x.size) })),
    freedMb: dry ? 0 : mb(orphans.reduce((s, x) => s + x.size, 0)),
  });
}

// ---------- Vokabular ----------
const KIND: Record<string, { t: string; p: string; label: string }> = {
  model: { t: T.models, p: "MOD", label: "Name / Kuerzel" },
  expression: { t: T.expressions, p: "EXP", label: "Bezeichnung" },
  depiction: { t: T.depictions, p: "DEP", label: "Bezeichnung" },
};
const ID_FIELD: Record<string, string> = {
  model: "Model ID", expression: "Expression ID", depiction: "Depiction ID",
};

async function vocab() {
  const out: any = {};
  for (const k of Object.keys(KIND)) {
    const recs = await atAll(BASE, KIND[k].t);
    out[k] = recs.map((r) => ({
      id: r.fields[ID_FIELD[k]],
      name: r.fields[KIND[k].label] ?? "",
      category: r.fields["Kategorie"] ?? null,
      urteil: r.fields["Urteil"] ?? null,
    })).filter((x) => x.id);
  }
  return json(out);
}

async function addVocab(req: Request) {
  const b = await req.json();
  const k = KIND[b.kind];
  if (!k) return json({ error: "kind muss model|expression|depiction sein" }, 400);
  if (!b.name) return json({ error: "name fehlt" }, 400);
  const recs = await atAll(BASE, k.t, `fields[]=${encodeURIComponent(ID_FIELD[b.kind])}`);
  const seq = recs.reduce((m, r) => {
    const n = parseInt(String(r.fields[ID_FIELD[b.kind]] ?? "").split("-")[1] ?? "0", 10);
    return Number.isFinite(n) && n > m ? n : m;
  }, 0) + 1;
  const id = `${k.p}-${String(seq).padStart(2, "0")}`;
  const fields: any = { [ID_FIELD[b.kind]]: id, [k.label]: b.name, Urteil: "In Pruefung" };
  if (b.category) fields["Kategorie"] = b.category;
  await atCreate(BASE, k.t, [{ fields }]);
  return json({ id, name: b.name });
}

// ---------- Zuordnung pro Cluster ----------
async function assign(req: Request) {
  const b = await req.json();
  if (!b.cluster) return json({ error: "cluster fehlt" }, 400);
  const recs = await atAll(BASE, T.assets, "filterByFormula=" + encodeURIComponent(`{Cluster}=\"${b.cluster}\"`));
  if (!recs.length) return json({ error: `Cluster ${b.cluster} hat keine Assets.` }, 404);
  const fields: any = {};
  if (b.model) fields["Model ID"] = b.model;
  if (b.expression) fields["Expression ID"] = b.expression;
  if (b.depiction) fields["Depiction ID"] = b.depiction;
  if (b.produkt) fields["Produkt"] = b.produkt;
  if (b.colorway) fields["Colorway"] = b.colorway;
  const n = await atPatch(BASE, T.assets, recs.map((r) => ({ id: r.id, fields })));
  return json({ cluster: b.cluster, updated: n });
}

// ---------- Queue ----------
// Mit ?reviewer=Name liefert die Queue alle Assets, die DIESE Person noch nicht
// bewertet hat (Decision und Shadows laufen parallel auf dieselben Assets).
// Ohne reviewer: altes Verhalten (Status Queued).
async function queue(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const reviewer = new URL(req.url).searchParams.get("reviewer");
  let recs;
  if (reviewer) {
    const all = await atAll(f.base, f.assets, "sort[0][field]=Asset ID&sort[0][direction]=asc");
    const revs = await atAll(
      f.base, f.reviews,
      "filterByFormula=" + encodeURIComponent(`{Reviewer}=\"${reviewer}\"`) + "&fields[]=Asset ID",
    );
    const done = new Set(revs.map((r) => r.fields["Asset ID"]).filter(Boolean));
    recs = all.filter((r) => !done.has(r.fields["Asset ID"]));
  } else {
    recs = await atAll(
      f.base, f.assets,
      "filterByFormula=" + encodeURIComponent(`{Status}=\"Queued\"`) +
        "&sort[0][field]=Asset ID&sort[0][direction]=asc",
    );
  }
  return json({
    assets: recs.map((r) => ({
      recordId: r.id,
      id: r.fields["Asset ID"],
      cluster: r.fields["Cluster"] ?? "",
      position: r.fields["Position"] ?? null,
      model: r.fields["Model ID"] ?? null,
      expression: r.fields["Expression ID"] ?? null,
      depiction: r.fields["Depiction ID"] ?? null,
      produkt: r.fields["Produkt"] ?? r.fields["Titel"] ?? "",
      colorway: r.fields["Colorway"] ?? "",
      batch: r.fields["Batch"] ?? "",
      // Thumbnail zuerst (schnell), volle Aufloesung fuer Zoom/Nachladen.
      // Video-Fallback: fehlt das Airtable-Attachment (Fetch stumm fehlgeschlagen),
      // spielt die App direkt vom public Bucket ueber "Storage-Pfad".
      image: r.fields["Preview"]?.[0]?.thumbnails?.large?.url ?? r.fields["Preview"]?.[0]?.url ?? storageUrl(r),
      imageFull: r.fields["Preview"]?.[0]?.url ?? storageUrl(r),
      // MIME-Type von Airtable zuerst; format=video ist immer Video -- auch wenn das
      // Attachment noch in Verarbeitung ist (kein type) oder ganz fehlt.
      kind: String(r.fields["Preview"]?.[0]?.type ?? "").startsWith("video/") || f.key === "video" ? "video" : "image",
      figma: r.fields["Figma Link"] ?? null,
      // Postcards: Rueckseiten der Gruppe (naechste zuerst); leer bei anderen Formaten.
      backImages: (r.fields["Back Preview"] ?? []).map((a: any) => a?.thumbnails?.large?.url ?? a?.url).filter(Boolean),
      backImagesFull: (r.fields["Back Preview"] ?? []).map((a: any) => a?.url).filter(Boolean),
    })),
  });
}

// Filtert reine Lob-Kommentare ("Mega", "Top") aus dem Auto-Regel-Vorschlag —
// Substanz-Heuristik, kein Ersatz fuer menschliche Pruefung: zu kurze Texte
// UND Texte, die nach Abzug von Lob-Woertern kaum noch Inhalt haben, zaehlen
// nicht als Regel-Vorschlag. Bewusst grosszuegig, um echte kurze Beobachtungen
// nicht zu verlieren (Grenzfaelle wird es weiterhin geben).
const PRAISE_WORDS = new Set([
  "mega", "nice", "super", "geil", "gut", "top", "passt", "schoen", "schön",
  "genial", "krass", "stark", "cool", "perfekt", "wow", "love", "amazing",
]);
function isSubstantiveComment(text: string): boolean {
  const t = text.trim();
  if (t.length < 25) return false;
  const words = t.toLowerCase().replace(/[^\p{L}\s]/gu, "").split(/\s+/).filter(Boolean);
  const contentWords = words.filter((w) => !PRAISE_WORDS.has(w));
  return contentWords.length >= 3;
}

// ---------- Review ----------
async function review(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const b = await req.json();
  for (const k of ["recordId", "assetId", "reviewer", "role", "verdict"]) {
    if (!b[k]) return json({ error: `${k} fehlt` }, 400);
  }
  const passt = b.verdict === "Passt";
  const fields: any = {
    Review: `${b.assetId} · ${b.reviewer}`,
    "Asset ID": b.assetId,
    Reviewer: b.reviewer,
    Rolle: b.role,
    Gesamt: passt ? "Passt" : "Abweichung",
    Kommentar: b.comment ?? "",
    Sekunden: b.seconds ?? null,
    Session: b.session ?? "",
    "Reviewed at": new Date().toISOString(),
  };
  for (const [axis, failField] of Object.entries(f.axes)) {
    fields[axis] = passt ? "Passt" : b.axis === axis ? "Off" : "Passt";
    if (!passt && b.axis === axis) fields[failField] = b.tags ?? [];
  }

  const rec = await atCreate(f.base, f.reviews, [{ fields }]);

  // Nur Decision schreibt den Asset-Status fort. Shadow aendert nichts.
  if (b.role === "Decision") {
    await atPatch(f.base, f.assets, [{ id: b.recordId, fields: { Status: passt ? "Passt" : "Abweichung" } }]);
    // Paket-fertig-Push (Jonas/Flo): wenn nach diesem Decision-Review kein
    // Queued-Asset im selben Batch mehr uebrig ist, war das der letzte. Rein
    // event-getrieben (kein Cron/Polling) -- haengt direkt an dieser Schreibung.
    try {
      const own = await at(f.base, `${f.assets}/${b.recordId}`);
      const batch = own?.fields?.["Batch"];
      if (batch) {
        const inBatch = await atAll(f.base, f.assets, "filterByFormula=" + encodeURIComponent(`{Batch}="${batch}"`));
        const stillOpen = inBatch.filter((r) => r.fields["Status"] === "Queued").length;
        if (stillOpen === 0 && inBatch.length > 0) {
          await notify(`${f.label}: Paket ${batch} komplett von ${b.reviewer} durchgereviewed (${inBatch.length} Assets)`, {
            title: "Paket fertig",
            tags: ["white_check_mark"],
          });
        }
      }
    } catch (e) {
      console.log(`[batch-notify] fehlgeschlagen: ${String(e)}`);
    }
  }

  // Positiver Decision-Kommentar (Max) => automatisch als Regel-Vorschlag
  // in die Regeln-Tabelle. Max bestaetigt/verwirft dort (Status).
  let ruleId: string | null = null;
  if (b.role === "Decision" && passt && isSubstantiveComment(b.comment ?? "")) {
    try {
      const regeln = await atAll(BASE, T.regeln, "fields[]=Regel ID");
      const seq = regeln.reduce((m, r) => {
        const n = parseInt(String(r.fields["Regel ID"] ?? "").split("-")[1] ?? "0", 10);
        return Number.isFinite(n) && n > m ? n : m;
      }, 0) + 1;
      ruleId = `REG-${String(seq).padStart(2, "0")}`;
      await atCreate(BASE, T.regeln, [{ fields: {
        "Regel ID": ruleId,
        Regel: String(b.comment).trim(),
        Achse: "Allgemein",
        Status: "Vorschlag",
        Quelle: `Review ${b.assetId} · ${b.reviewer} (${f.key})`,
        Erstellt: new Date().toISOString(),
      } }]);
    } catch (e) {
      console.log(`[rules] Vorschlag fehlgeschlagen: ${String(e)}`);
      ruleId = null;
    }
  }
  return json({ ok: true, reviewId: rec[0].id, ...(ruleId ? { ruleProposal: ruleId } : {}) });
}

// ---------- Fail-Tags ----------
// Liefert alle bekannten Fail-Tag-Optionen pro Achse, damit selbst angelegte
// Tags (z. B. "Koerperhaltung") auf allen Geraeten als Chips erscheinen.
// "ranked" sortiert sie fuer die App: die App zeigt je Achse nur die ersten paar.
const RANK_WINDOW = 50;
// Rangliste je Achse aus den Ablehnungen der Decision: zuerst die Tags, die in den
// letzten RANK_WINDOW Ablehnungen am haeufigsten gewaehlt wurden (Gleichstand: der
// zuletzt benutzte), danach aeltere Nutzung (zuletzt benutzt zuerst).
function rankTags(revs: any[], axes: Record<string, string>, win = RANK_WINDOW): Record<string, string[]> {
  const when = (r: any) => String(r.fields?.["Reviewed at"] ?? r.createdTime ?? "");
  const sorted = [...revs].sort((a, b) => when(b).localeCompare(when(a)));
  const out: Record<string, string[]> = {};
  for (const [axis, fname] of Object.entries(axes)) {
    const stat = new Map<string, { recent: number; first: number }>();
    sorted.forEach((r, i) => {
      for (const t of r.fields?.[fname] ?? []) {
        const s = stat.get(t) ?? { recent: 0, first: i };
        if (i < win) s.recent++;
        stat.set(t, s);
      }
    });
    out[axis] = [...stat.entries()]
      .sort((a, b) => b[1].recent - a[1].recent || a[1].first - b[1].first)
      .map(([t]) => t);
  }
  return out;
}
async function tagRanking(f: Fmt): Promise<Record<string, string[]>> {
  const q = new URLSearchParams();
  for (const x of [...Object.values(f.axes), "Reviewed at"]) q.append("fields[]", x);
  q.set("filterByFormula", "AND({Rolle}='Decision',{Gesamt}='Abweichung')");
  return rankTags(await atAll(f.base, f.reviews, q.toString()), f.axes);
}
// Haengt die Rangliste an: benutzte Tags zuerst, dann die uebrigen Optionen.
// Schlaegt die Rangliste fehl, bleibt die Antwort wie bisher (ohne "ranked").
async function withRanking(f: Fmt, body: { source: string; tags: Record<string, string[]> }, rankP: Promise<Record<string, string[]> | null>) {
  const used = await rankP;
  if (!used) return json(body);
  const ranked: Record<string, string[]> = {};
  for (const axis of Object.keys(f.axes)) {
    const u = used[axis] ?? [];
    ranked[axis] = [...u, ...(body.tags[axis] ?? []).filter((t) => !u.includes(t))];
  }
  return json({ ...body, ranked });
}
async function failtags(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const rankP = tagRanking(f).catch((e) => { console.log(`[failtags] Rangliste fehlgeschlagen: ${String(e)}`); return null; });
  try {
    const r = await fetch(`https://api.airtable.com/v0/meta/bases/${f.base}/tables`, {
      headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
    });
    if (r.ok) {
      const b = await r.json();
      const tbl = (b.tables ?? []).find((t: any) => t.id === f.reviews);
      const out: Record<string, string[]> = {};
      for (const [axis, fname] of Object.entries(f.axes)) {
        const fld = tbl?.fields?.find((x: any) => x.name === fname);
        out[axis] = (fld?.options?.choices ?? []).map((c: any) => c.name);
      }
      return await withRanking(f, { source: "meta", tags: out }, rankP);
    }
  } catch (_e) { /* Fallback unten */ }
  const failFields = Object.values(f.axes);
  const revs = await atAll(f.base, f.reviews, failFields.map((x) => `fields[]=${encodeURIComponent(x)}`).join("&"));
  const out: Record<string, string[]> = {};
  for (const axis of Object.keys(f.axes)) out[axis] = [];
  for (const r of revs) {
    for (const [axis, fname] of Object.entries(f.axes)) {
      for (const t of r.fields[fname] ?? []) if (!out[axis].includes(t)) out[axis].push(t);
    }
  }
  return await withRanking(f, { source: "reviews", tags: out }, rankP);
}

// ---------- Baseline ----------
// Friert den aktuellen Board-Stand ein: alle Bilder in der Spalte, die noch
// nicht als Asset importiert sind, werden kuenftig vom Sync uebersprungen.
async function baseline(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const guard = requireFigma(f); if (guard) return guard;
  const col = await boardColumn(f);
  if ("error" in col) return col.error;
  const existing = await atAll(f.base, f.assets, "fields[]=Figma Node ID");
  const imported = new Set(existing.map((r) => r.fields["Figma Node ID"]).filter(Boolean));
  const toSkip = col.inCol!.filter((n) => !imported.has(n.id)).map((n) => ({ node_id: n.id }));
  for (let i = 0; i < toSkip.length; i += 500) {
    await pg("sync_baseline", { method: "POST", body: JSON.stringify(toSkip.slice(i, i + 500)) });
  }
  return json({ baselined: toSkip.length, importiert: imported.size, boardGesamt: col.inCol!.length });
}

// ---------- Regeln ----------
async function rules() {
  const recs = await atAll(BASE, T.regeln, "sort[0][field]=Regel ID&sort[0][direction]=asc");
  return json({
    rules: recs
      .filter((r) => r.fields["Status"] !== "Verworfen")
      .map((r) => ({
        id: r.fields["Regel ID"] ?? "",
        regel: r.fields["Regel"] ?? "",
        achse: r.fields["Achse"] ?? "Allgemein",
        status: r.fields["Status"] ?? "Vorschlag",
        quelle: r.fields["Quelle"] ?? "",
      })),
  });
}

// ---------- Undo ----------
// Nimmt ein Review zurueck (App-Funktion "UNDO").
// Bei Decision-Reviews wird der Asset-Status wieder auf Queued gesetzt.
async function unreview(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const b = await req.json();
  if (!b.reviewId) return json({ error: "reviewId fehlt" }, 400);
  const rec = await at(f.base, `${f.reviews}/${b.reviewId}`);
  await at(f.base, `${f.reviews}/${b.reviewId}`, { method: "DELETE" });
  if (rec?.fields?.["Rolle"] === "Decision" && b.recordId) {
    await atPatch(f.base, f.assets, [{ id: b.recordId, fields: { Status: "Queued" } }]);
  }
  return json({ ok: true });
}

// ---------- Rollup (Statics: Vokabular-Mapping) ----------
async function rollup() {
  const revs = await atAll(BASE, T.reviews);
  const assets = await atAll(BASE, T.assets, "fields[]=Asset ID&fields[]=Model ID&fields[]=Expression ID&fields[]=Depiction ID");
  const map = new Map<string, any>();
  assets.forEach((a) => map.set(a.fields["Asset ID"], a.fields));

  const acc: Record<string, Record<string, { n: number; ok: number; tags: Record<string, number> }>> = {
    model: {}, expression: {}, depiction: {},
  };
  const KEYMAP: Record<string, string> = { model: "Model ID", expression: "Expression ID", depiction: "Depiction ID" };

  for (const r of revs) {
    if (r.fields["Rolle"] !== "Decision") continue; // Shadow zaehlt nicht
    const a = map.get(r.fields["Asset ID"]);
    if (!a) continue;
    const ok = r.fields["Gesamt"] === "Passt";
    const tags = [
      ...(r.fields["Fail Ausdruck"] ?? []),
      ...(r.fields["Fail Model"] ?? []),
      ...(r.fields["Fail Produktdarstellung"] ?? []),
    ];
    for (const kind of Object.keys(acc)) {
      const id = a[KEYMAP[kind]];
      if (!id) continue;
      acc[kind][id] = acc[kind][id] ?? { n: 0, ok: 0, tags: {} };
      acc[kind][id].n++;
      if (ok) acc[kind][id].ok++;
      tags.forEach((t: string) => (acc[kind][id].tags[t] = (acc[kind][id].tags[t] ?? 0) + 1));
    }
  }

  // Bestaetigte Kritik: Decision UND mindestens ein Shadow markieren dieselbe
  // Achse desselben Assets als Off. Diese Flags sind die Basis, um Models /
  // Szenen aus den Karteien zu werfen.
  const AXES = [
    { axis: "Ausdruck", fail: "Fail Ausdruck", kind: "expression" },
    { axis: "Model", fail: "Fail Model", kind: "model" },
    { axis: "Produktdarstellung", fail: "Fail Produktdarstellung", kind: "depiction" },
  ];
  const byAsset = new Map<string, { dec: any[]; sha: any[] }>();
  for (const r of revs) {
    const aid = r.fields["Asset ID"];
    if (!aid) continue;
    const slot = byAsset.get(aid) ?? { dec: [], sha: [] };
    if (r.fields["Rolle"] === "Decision") slot.dec.push(r);
    else if (r.fields["Rolle"] === "Shadow") slot.sha.push(r);
    byAsset.set(aid, slot);
  }
  const conf: Record<string, Record<string, { n: number; assets: string[]; tags: Record<string, number> }>> = {
    model: {}, expression: {}, depiction: {},
  };
  for (const [aid, s] of byAsset) {
    const af = map.get(aid);
    if (!af) continue;
    for (const ax of AXES) {
      const decOff = s.dec.some((r) => r.fields[ax.axis] === "Off");
      const shaOff = s.sha.some((r) => r.fields[ax.axis] === "Off");
      if (!decOff || !shaOff) continue;
      const id = af[KEYMAP[ax.kind]];
      if (!id) continue;
      const c = conf[ax.kind][id] = conf[ax.kind][id] ?? { n: 0, assets: [], tags: {} };
      c.n++;
      c.assets.push(aid);
      for (const r of [...s.dec, ...s.sha]) {
        for (const t of r.fields[ax.fail] ?? []) c.tags[t] = (c.tags[t] ?? 0) + 1;
      }
    }
  }
  const flags = Object.entries(conf).flatMap(([kind, o]) =>
    Object.entries(o).map(([id, v]) => ({
      kind, id, bestaetigt: v.n, assets: v.assets,
      gruende: Object.entries(v.tags).sort((a: any, b: any) => b[1] - a[1]).map(([t]) => t),
    }))).sort((a, b) => b.bestaetigt - a.bestaetigt);

  const shape = (o: Record<string, any>, kind: string) =>
    Object.entries(o).map(([id, v]) => {
      const rate = v.ok / v.n;
      return {
        id, n: v.n, ok: v.ok, rate: Math.round(rate * 100),
        bestaetigt: conf[kind][id]?.n ?? 0,
        vorschlag: rate >= 0.8 ? "Traegt" : rate >= 0.5 ? "Bedingt" : "Traegt nicht",
        topGrund: Object.entries(v.tags).sort((a: any, b: any) => b[1] - a[1])[0]?.[0] ?? null,
      };
    }).sort((a, b) => a.rate - b.rate);

  return json({
    model: shape(acc.model, "model"),
    expression: shape(acc.expression, "expression"),
    depiction: shape(acc.depiction, "depiction"),
    flags,
  });
}

// ---------- Artwork-Review (format=artworks) ----------
// Design-Team-Abstimmung in SCA PRODUCT-LAB. Bewertet werden ARTWORKS —
// die Queue ist der Airtable-View "⭐ 1. Open for ranking (Max/Vuven)"
// (Pipeline-Schritt 1; welche Artworks anstehen, steuert das Team ueber
// diesen View). Kein Figma-Sync. Zwei gleichberechtigte Entscheider
// (Vuven, Max) voten blind; die Votes landen in den BESTEHENDEN Feldern
// "Vuven Rank"/"Max Rank" (Confirm=Yes, Reject=No):
//   beide Yes -> "App Review Ergebnis" = Confirmed (weiter zu Schritt 2,
//                Robert/Requesting — gesteuert durch die View-Filter)
//   beide No  -> Rejected (aussortiert)
//   uneins    -> Konflikt; /conflicts zeigt beide Votes, /resolve schreibt
//                die Einigung und vereinheitlicht beide Ranks.
//   Alt-Splits (beide Ranks gesetzt und verschieden, Ergebnis leer — aus der
//   Zeit vor der App) zaehlen mit und erscheinen in /conflicts, ohne dass
//   die Queue-Views angefasst oder Felder nachgeschrieben werden.
// Kommentare > 3 Zeichen werden automatisch als Regel-Vorschlag (SKR-xx)
// in "Sketch Rules" gesammelt — Futter fuers Design-Brain; Max/Vuven
// bestaetigen/verwerfen per Status in Airtable.
const SK = {
  base: "appJr0gEyT3BUVr0A",     // SCA PRODUCT-LAB
  artworks: "tbl1LaUaqitf5OMyW",  // Tabelle "Artworks" (Queue-Quelle)
  view: "viwjoPLvEwk7aFl6z",      // View "⭐ 1. Open for ranking (Max/Vuven)"
  reviews: "tblByFgL2zJbJG3cP",   // Tabelle "Artwork Reviews"
  rules: "tblgRflphUBCOOt4o",     // Tabelle "Artwork Rules"
  reviewers: ["Vuven", "Max"],
  f: {
    autoId: "Auto-ID",
    desc: "Artwork-Description",
    tags: "Tags",
    image: "Attachments",
    notes: "Notes:",
    buyStatus: "buy process Status",
    result: "App Review Ergebnis",
    resultAt: "App Review Datum",
  },
};
// Votes leben in den bestehenden Ranking-Feldern der Artworks-Tabelle.
const skVoteField = (reviewer: string) => `${reviewer} Rank`;
const skToRank = (verdict: string) => (verdict === "Confirm" ? "Yes" : "No");
const skToVerdict = (rank: any) => (rank === "Yes" ? "Confirm" : rank === "No" ? "Reject" : null);

function skShape(r: any) {
  const f = r.fields ?? {};
  const img = f[SK.f.image]?.[0];
  return {
    recordId: r.id,
    id: `ART-${f[SK.f.autoId] ?? "?"}`,
    name: String(f[SK.f.desc] ?? "").trim(),
    concept: (f[SK.f.tags] ?? []).join(" · "),
    date: String(r.createdTime ?? "").slice(0, 10) || null,
    image: img?.thumbnails?.large?.url ?? img?.url ?? null,
    imageFull: img?.url ?? null,
    votes: { Vuven: skToVerdict(f[skVoteField("Vuven")]), Max: skToVerdict(f[skVoteField("Max")]) },
    result: f[SK.f.result] ?? null,
    status: f[SK.f.buyStatus] ?? null,
  };
}
function skFieldParams(): string {
  const names = [
    SK.f.autoId, SK.f.desc, SK.f.tags, SK.f.image, SK.f.buyStatus,
    skVoteField("Vuven"), skVoteField("Max"), SK.f.result,
  ];
  return names.map((n) => `fields[]=${encodeURIComponent(n)}`).join("&");
}

// Offene Artworks fuer einen Reviewer: im Ranking-View, Bild da, eigener Rank leer.
async function skQueue(req: Request) {
  const reviewer = new URL(req.url).searchParams.get("reviewer") ?? "";
  if (!SK.reviewers.includes(reviewer)) {
    return json({ error: `reviewer muss ${SK.reviewers.join("|")} sein` }, 400);
  }
  const formula = `AND({${SK.f.image}}!='', {${skVoteField(reviewer)}}='')`;
  const recs = await atAll(
    SK.base, SK.artworks,
    `view=${SK.view}&filterByFormula=${encodeURIComponent(formula)}&${skFieldParams()}` +
      `&sort[0][field]=${encodeURIComponent(SK.f.autoId)}&sort[0][direction]=asc`,
  );
  // "sketches"-Key doppelt ausgeliefert, solange der Uebergangs-Alias lebt
  // (gecachte alte App-Version liest d.sketches).
  const shaped = recs.map(skShape);
  return json({ artworks: shaped, sketches: shaped });
}

async function skReview(req: Request) {
  const b = await req.json();
  for (const k of ["recordId", "reviewer", "verdict"]) {
    if (!b[k]) return json({ error: `${k} fehlt` }, 400);
  }
  if (!SK.reviewers.includes(b.reviewer)) return json({ error: "reviewer muss Vuven|Max sein" }, 400);
  if (!["Confirm", "Reject"].includes(b.verdict)) return json({ error: "verdict muss Confirm|Reject sein" }, 400);

  const sk = await at(SK.base, `${SK.artworks}/${b.recordId}`);
  if (sk.fields?.[skVoteField(b.reviewer)]) {
    return json({ error: `${b.reviewer} hat dieses Artwork bereits bewertet.` }, 409);
  }
  const title = `ART-${sk.fields?.[SK.f.autoId] ?? b.recordId}`;

  const rec = await atCreate(SK.base, SK.reviews, [{ fields: {
    Review: `${title} — ${b.reviewer}`,
    Artwork: [b.recordId],
    "Artwork Record ID": b.recordId,
    Reviewer: b.reviewer,
    Votum: b.verdict,
    "Feedback Tags": b.tags ?? [],
    Kommentar: b.comment ?? "",
    Datum: new Date().toISOString(),
  } }]);

  // Vote in den bestehenden Rank-Feldern vermerken (Confirm=Yes, Reject=No);
  // liegt der andere Rank schon vor -> Konsens-Logik. Die Ranks selbst sind
  // der Prozess-Trigger fuer die nachgelagerten Pipeline-Views (Robert etc.).
  const rank = skToRank(b.verdict);
  const patch: any = { [skVoteField(b.reviewer)]: rank };
  const other = SK.reviewers.find((r) => r !== b.reviewer)!;
  const otherRank = sk.fields?.[skVoteField(other)] ?? null;
  let result: string | null = null;
  if (otherRank) {
    result = otherRank === rank ? (rank === "Yes" ? "Confirmed" : "Rejected") : "Konflikt";
    patch[SK.f.result] = result;
    patch[SK.f.resultAt] = new Date().toISOString();
  }
  await atPatch(SK.base, SK.artworks, [{ id: b.recordId, fields: patch }]);

  // Substanzielle Kommentare (Confirm UND Reject) werden Regel-Vorschlaege —
  // Ziel ist, moeglichst viele Learnings einzusammeln.
  let ruleId: string | null = null;
  if ((b.comment ?? "").trim().length > 3) {
    try {
      ruleId = await skAddRule(String(b.comment).trim(), `Artwork-Review ${title} · ${b.reviewer} (${b.verdict})`);
    } catch (e) {
      console.log(`[sk-rules] Vorschlag fehlgeschlagen: ${String(e)}`);
    }
  }
  return json({ ok: true, reviewId: rec[0].id, result, ...(ruleId ? { ruleProposal: ruleId } : {}) });
}

async function skAddRule(text: string, quelle: string, bereich = "Allgemein", notizen = ""): Promise<string> {
  const rules = await atAll(SK.base, SK.rules, "fields[]=Rule%20ID");
  const seq = rules.reduce((m, r) => {
    const n = parseInt(String(r.fields["Rule ID"] ?? "").split("-")[1] ?? "0", 10);
    return Number.isFinite(n) && n > m ? n : m;
  }, 0) + 1;
  const id = `SKR-${String(seq).padStart(2, "0")}`;
  await atCreate(SK.base, SK.rules, [{ fields: {
    "Rule ID": id,
    Regel: text,
    Bereich: bereich,
    Status: "Vorschlag",
    Quelle: quelle,
    ...(notizen ? { Notizen: notizen } : {}),
    Erstellt: new Date().toISOString().slice(0, 10),
  } }]);
  return id;
}

// Undo: Review-Record loeschen, Rank-Feld leeren; ein bereits berechnetes
// Ergebnis wird zurueckgenommen (das Artwork faellt damit zurueck in den
// Ranking-View).
async function skUnreview(req: Request) {
  const b = await req.json();
  if (!b.reviewId) return json({ error: "reviewId fehlt" }, 400);
  const rec = await at(SK.base, `${SK.reviews}/${b.reviewId}`);
  const reviewer = rec?.fields?.["Reviewer"];
  const recordId = b.recordId ?? rec?.fields?.["Artwork Record ID"];
  await at(SK.base, `${SK.reviews}/${b.reviewId}`, { method: "DELETE" });
  if (!reviewer || !recordId) return json({ ok: true, note: "Review geloescht, Artwork unveraendert." });

  const sk = await at(SK.base, `${SK.artworks}/${recordId}`);
  const patch: any = { [skVoteField(reviewer)]: null };
  if (sk.fields?.[SK.f.result]) {
    patch[SK.f.result] = null;
    patch[SK.f.resultAt] = null;
  }
  await atPatch(SK.base, SK.artworks, [{ id: recordId, fields: patch }]);
  return json({ ok: true });
}

// Offener Konflikt = App-Ergebnis "Konflikt" ODER Alt-Split von vor der App
// (beide Ranks gesetzt, verschieden, Ergebnis leer). Bewusst OHNE View und
// OHNE Schreiben: die Pipeline-Views bleiben, wie sie sind, und niemand
// backfillt "App Review Ergebnis".
const SK_STALE_DAYS = 30;
const SK_CONFLICTS_URL = "https://scmakinas.github.io/sc-creative-reviews/artworks/#konflikte";

function skOpenConflictFormula(): string {
  const result = `{${SK.f.result}}`;
  const vuven = `{${skVoteField("Vuven")}}`;
  const max = `{${skVoteField("Max")}}`;
  return `OR(${result}='Konflikt',AND(OR(${result}='',${result}=BLANK()),${vuven}!='',${max}!='',${vuven}!=${max}))`;
}

function skConflictFlags(fields: any) {
  const result = String(fields?.[SK.f.result] ?? "").trim();
  const vuven = String(fields?.[skVoteField("Vuven")] ?? "").trim();
  const max = String(fields?.[skVoteField("Max")] ?? "").trim();
  const legacy = result === "" && vuven !== "" && max !== "" && vuven !== max;
  const raw = fields?.[SK.f.resultAt];
  const parsed = Date.parse(String(raw ?? ""));
  const ageDays = raw && Number.isFinite(parsed) ? (Date.now() - parsed) / 86_400_000 : null;
  return {
    legacy,
    stale: ageDays !== null && ageDays > SK_STALE_DAYS,
    ageDays,
    resultAt: ageDays !== null ? new Date(parsed).toISOString() : null,
  };
}

function skTally(recs: any[]) {
  let stale = 0, legacy = 0;
  for (const r of recs) {
    const flags = skConflictFlags(r.fields ?? {});
    if (flags.stale) stale++;
    if (flags.legacy) legacy++;
  }
  return { open: recs.length, stale, legacy };
}

function skConflictPushMessage(stats: { open: number; stale: number; legacy: number }): string {
  const noun = stats.open === 1 ? "Konflikt" : "Konflikte";
  let msg = `${stats.open} ${noun} offen, ${stats.stale} älter als ${SK_STALE_DAYS} Tage`;
  if (stats.legacy) {
    msg += ` (${stats.legacy} Alt-Vote${stats.legacy === 1 ? "" : "s"} ohne Ergebnis)`;
  }
  return msg;
}

function skConflictStatFields(): string {
  return [SK.f.autoId, SK.f.result, SK.f.resultAt, skVoteField("Vuven"), skVoteField("Max")]
    .map((n) => `fields[]=${encodeURIComponent(n)}`).join("&");
}

async function skConflictRecords(fieldParams: string): Promise<any[]> {
  const sks = await atAll(
    SK.base, SK.artworks,
    `filterByFormula=${encodeURIComponent(skOpenConflictFormula())}&${fieldParams}`,
  );
  // Aelteste zuerst (ohne Datum ganz oben — das sind die unsichtbaren Alt-Splits).
  sks.sort((a, b) => {
    const aa = skConflictFlags(a.fields ?? {}).ageDays;
    const bb = skConflictFlags(b.fields ?? {}).ageDays;
    if (aa === null && bb === null) return 0;
    if (aa === null) return -1;
    if (bb === null) return 1;
    return bb - aa;
  });
  return sks;
}

async function skConflictStats() {
  return skTally(await skConflictRecords(skConflictStatFields()));
}

// Konflikte: App-Uneinigkeit plus Alt-Splits. Liefert beide Votes inkl.
// Tags/Kommentaren; fehlen Review-Records (typisch fuer Alt-Votes), zeigt
// die App die Ranks aus dem Artwork selbst.
async function skConflicts() {
  const sks = await skConflictRecords(
    `${skFieldParams()}&fields[]=${encodeURIComponent(SK.f.resultAt)}`,
  );
  const stats = skTally(sks);
  if (!sks.length) return json({ conflicts: [], ...stats });
  const revs = await atAll(SK.base, SK.reviews);
  const byId = new Map<string, any[]>();
  for (const r of revs) {
    const sid = r.fields?.["Artwork Record ID"];
    if (!sid) continue;
    if (!byId.has(sid)) byId.set(sid, []);
    byId.get(sid)!.push(r);
  }
  return json({
    ...stats,
    conflicts: sks.map((s) => {
      const flags = skConflictFlags(s.fields ?? {});
      return {
        ...skShape(s),
        legacy: flags.legacy,
        stale: flags.stale,
        resultAt: flags.resultAt,
        reviews: (byId.get(s.id) ?? []).map((r) => ({
          reviewId: r.id,
          reviewer: r.fields?.["Reviewer"] ?? "",
          verdict: r.fields?.["Votum"] ?? "",
          tags: r.fields?.["Feedback Tags"] ?? [],
          comment: r.fields?.["Kommentar"] ?? "",
          date: r.fields?.["Datum"] ?? null,
        })),
      };
    }),
  });
}

// Einigung nach Diskussion: vereinheitlicht BEIDE Ranks auf die finale
// Entscheidung (damit laeuft das Artwork sauber in die Pipeline weiter),
// setzt das Ergebnis und haengt die Klaerungs-Notiz ans Notes-Feld.
async function skResolve(req: Request) {
  const b = await req.json();
  for (const k of ["recordId", "verdict"]) {
    if (!b[k]) return json({ error: `${k} fehlt` }, 400);
  }
  if (!["Confirm", "Reject"].includes(b.verdict)) return json({ error: "verdict muss Confirm|Reject sein" }, 400);
  const sk = await at(SK.base, `${SK.artworks}/${b.recordId}`);
  const confirmed = b.verdict === "Confirm";
  const rank = skToRank(b.verdict);
  const patch: any = {
    [skVoteField("Vuven")]: rank,
    [skVoteField("Max")]: rank,
    [SK.f.result]: confirmed ? "Confirmed" : "Rejected",
    [SK.f.resultAt]: new Date().toISOString(),
  };
  if ((b.comment ?? "").trim()) {
    const old = String(sk.fields?.[SK.f.notes] ?? "").trim();
    const line = `Konflikt geklaert (${new Date().toISOString().slice(0, 10)}, ${confirmed ? "Yes" : "No"}): ${String(b.comment).trim()}`;
    patch[SK.f.notes] = old ? `${old}\n${line}` : line;
  }
  await atPatch(SK.base, SK.artworks, [{ id: b.recordId, fields: patch }]);
  let ruleId: string | null = null;
  if ((b.comment ?? "").trim().length > 3) {
    try {
      const title = `ART-${sk.fields?.[SK.f.autoId] ?? b.recordId}`;
      ruleId = await skAddRule(String(b.comment).trim(), `Konflikt-Klaerung ${title} (${b.verdict})`);
    } catch (e) {
      console.log(`[sk-rules] Vorschlag fehlgeschlagen: ${String(e)}`);
    }
  }
  return json({ ok: true, result: patch[SK.f.result], ...(ruleId ? { ruleProposal: ruleId } : {}) });
}

async function skRules() {
  const recs = await atAll(SK.base, SK.rules, "sort[0][field]=Rule%20ID&sort[0][direction]=asc");
  return json({
    rules: recs
      .filter((r) => r.fields["Status"] !== "Verworfen")
      .map((r) => ({
        id: r.fields["Rule ID"] ?? "",
        regel: r.fields["Regel"] ?? "",
        bereich: r.fields["Bereich"] ?? "Allgemein",
        status: r.fields["Status"] ?? "Vorschlag",
        quelle: r.fields["Quelle"] ?? "",
      })),
  });
}

// Bekannte Feedback-Tags (Select-Optionen der Reviews-Tabelle), damit selbst
// angelegte Freitext-Tags auf allen Geraeten als Chips erscheinen.
async function skFailtags() {
  try {
    const r = await fetch(`https://api.airtable.com/v0/meta/bases/${SK.base}/tables`, {
      headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
    });
    if (r.ok) {
      const b = await r.json();
      const tbl = (b.tables ?? []).find((t: any) => t.id === SK.reviews);
      const fld = tbl?.fields?.find((x: any) => x.name === "Feedback Tags");
      return json({ source: "meta", tags: (fld?.options?.choices ?? []).map((c: any) => c.name) });
    }
  } catch (_e) { /* Fallback unten */ }
  const revs = await atAll(SK.base, SK.reviews, "fields[]=Feedback%20Tags");
  const tags: string[] = [];
  for (const r of revs) for (const t of r.fields["Feedback Tags"] ?? []) if (!tags.includes(t)) tags.push(t);
  return json({ source: "reviews", tags });
}

// Handy-Push an die Reviewer, wenn Artworks im Ranking liegen. Bewusst NICHT
// automatisch getriggert (kein Cron auf dieser Route): Der Import-Prozess
// (Design-Engine / Claude-Session) ruft POST /notify?format=artworks auf,
// NACHDEM neue Artworks eingespielt sind. Anzahl kommt live aus der Queue;
// bei leerer Queue wird nichts gesendet. Optionaler Body {message}
// ueberschreibt den Text. Offene Konflikte laufen ueber POST /remind.
async function skNotifyQueue(req: Request) {
  const b = await req.json().catch(() => ({}));
  const count = async (reviewer: string) =>
    (await atAll(
      SK.base, SK.artworks,
      `view=${SK.view}&filterByFormula=${encodeURIComponent(`AND({${SK.f.image}}!='', {${skVoteField(reviewer)}}='')`)}` +
        `&fields[]=${encodeURIComponent(SK.f.autoId)}`,
    )).length;
  const [qV, qM] = await Promise.all([count("Vuven"), count("Max")]);
  const open = Math.max(qV, qM);
  if (!open) return json({ notified: false, queue: { Vuven: qV, Max: qM }, note: "Queue leer — kein Push." });
  const msg = String(b?.message ?? "").trim() ||
    `${open} Artwork${open === 1 ? "" : "s"} offen im Ranking (Vuven ${qV} · Max ${qM})`;
  const push = await notify(msg, {
    title: "Artwork Review",
    click: "https://scmakinas.github.io/sc-creative-reviews/artworks/",
    tags: ["art"],
    topicKey: "ntfy_topic_artworks",
  });
  return json({
    notified: push.ok, queue: { Vuven: qV, Max: qM }, push,
    ...(push.ok ? {} : { note: "ntfy hat den Push NICHT angenommen — siehe push." }),
  });
}

// Konflikt-Erinnerung. Getrennt von /notify, damit der Import-Push fuer neue
// Artworks unveraendert bleibt. Sendet nur bei offenen Konflikten > 0.
// ?dry=1 (oder Body {dry:true}) liefert Zaehler und Text, ohne ntfy aufzurufen.
// Der taegliche Trigger liegt in Postgres (pg_cron), nicht hier.
async function skRemind(req: Request) {
  const url = new URL(req.url);
  const b = await req.json().catch(() => ({}));
  const dry = url.searchParams.get("dry") === "1" || b?.dry === true;
  const stats = await skConflictStats();
  const message = String(b?.message ?? "").trim() || skConflictPushMessage(stats);
  const payload = {
    notified: false,
    dry,
    conflicts: stats.open,
    stale: stats.stale,
    legacy: stats.legacy,
    message,
    click: SK_CONFLICTS_URL,
  };
  if (!stats.open) {
    return json({ ...payload, note: "Keine offenen Konflikte — kein Push." });
  }
  if (dry) return json({ ...payload, note: "dry=1 — kein Push." });
  const push = await notify(message, {
    title: "Artwork Review · Konflikte",
    click: SK_CONFLICTS_URL,
    tags: ["warning", "art"],
    topicKey: "ntfy_topic_artworks",
  });
  return json({
    ...payload, notified: push.ok, push,
    ...(push.ok ? {} : { note: "ntfy hat den Push NICHT angenommen — siehe push." }),
  });
}

// Programmatischer Regel-Vorschlag (z.B. aus anderen Claude-Sessions /
// Analysen): {regel, quelle?, bereich?, notizen?} -> SKR-xx, Status "Vorschlag".
async function skAddRuleRoute(req: Request) {
  const b = await req.json().catch(() => ({}));
  if (!String(b?.regel ?? "").trim()) return json({ error: "regel fehlt" }, 400);
  const id = await skAddRule(
    String(b.regel).trim(),
    String(b.quelle ?? "").trim() || "Manuell via /addrule",
    String(b.bereich ?? "").trim() || "Allgemein",
    String(b.notizen ?? "").trim(),
  );
  return json({ ok: true, ruleId: id });
}

// Generischer ntfy-Push fuer alle Board-/Upload-Formate (artworks hat skNotifyQueue):
// zaehlt die offenen (Status=Queued) Assets des Formats und pusht sie aufs Topic
// app_config.ntfy_topic_<format> (Fallback ntfy_topic). Leere Queue = kein Push.
// Optionaler Body {message} ueberschreibt den Text.
// notified = ntfy hat angenommen (nicht mehr: "wir haben es versucht").
// ?dry=1 sendet nichts und meldet nur, welcher Topic-Schluessel benutzt wuerde.
// ?probe=1 sendet real an "<topic>-probe" — Zustelltest ohne Ping an Abonnenten.
async function notifyQueue(req: Request) {
  const f = fmtOf(req);
  if (!f) return json({ error: "unbekanntes format" }, 400);
  const url = new URL(req.url);
  const b = await req.json().catch(() => ({}));
  const dry = url.searchParams.get("dry") === "1" || b?.dry === true;
  const probe = url.searchParams.get("probe") === "1" || b?.probe === true;
  const open = await atAll(
    f.base, f.assets,
    "filterByFormula=" + encodeURIComponent(`{Status}="Queued"`) + "&fields[]=Asset%20ID",
  );
  if (!open.length) return json({ notified: false, queue: 0, note: "Queue leer — kein Push." });
  const msg = String(b?.message ?? "").trim() || `${open.length} ${f.label} offen zur Review`;
  const topicKey = `ntfy_topic_${f.key}`;
  if (dry) {
    const t = await pushTopic(topicKey).catch(() => null);
    return json({
      notified: false, dry: true, queue: open.length, format: f.key, message: msg,
      topicKey: t?.used ?? null, topicGesetzt: !!t?.topic, note: "dry=1 — kein Push.",
    });
  }
  const push = await notify(msg, {
    title: `Creative Review · ${f.label}`,
    click: "https://scmakinas.github.io/sc-creative-reviews/",
    tags: ["framed_picture"],
    topicKey,
    probe,
  });
  return json({
    notified: push.ok && !probe, queue: open.length, format: f.key, push,
    ...(probe ? { probe: true, note: "probe=1 — ging an das Probe-Topic, kein Abonnent wurde gepingt." } : {}),
    ...(!push.ok ? { note: "ntfy hat den Push NICHT angenommen — siehe push." } : {}),
  });
}

// Offene Assets je Format (Status=Queued = wartet auf die Decision). Die App
// zeigt damit nur Reiter, in denen etwas zu reviewen ist; der Rest steckt im
// Menue "ALLE". Bewusst reviewer-unabhaengig (ein billiger Filter-Call pro
// Format statt Assets+Reviews komplett zu laden). Fehler eines Formats =>
// null, die App blendet den Reiter dann vorsichtshalber ein.
async function counts() {
  const keys = Object.keys(FORMATS);
  const res = await Promise.all(keys.map(async (k) => {
    const f = FORMATS[k];
    try {
      const open = await atAll(
        f.base, f.assets,
        "filterByFormula=" + encodeURIComponent(`{Status}="Queued"`) + "&fields[]=Asset%20ID",
      );
      return open.length;
    } catch (_e) {
      return null;
    }
  }));
  const out: Record<string, number | null> = {};
  keys.forEach((k, i) => { out[k] = res[i]; });
  return json({ counts: out });
}

// Diagnose: prueft den Airtable-Zugriff (PAT!) und liefert Queue-Staende.
async function skProbe() {
  const t0 = Date.now();
  const count = async (formula: string, view = "") =>
    (await atAll(
      SK.base, SK.artworks,
      `${view ? `view=${view}&` : ""}filterByFormula=${encodeURIComponent(formula)}&fields[]=${encodeURIComponent(SK.f.autoId)}`,
    )).length;
  const [qV, qM, conflictStats] = await Promise.all([
    count(`AND({${SK.f.image}}!='', {${skVoteField("Vuven")}}='')`, SK.view),
    count(`AND({${SK.f.image}}!='', {${skVoteField("Max")}}='')`, SK.view),
    skConflictStats(),
  ]);
  const revs = await atAll(SK.base, SK.reviews, "fields[]=Reviewer");
  const rules = await atAll(SK.base, SK.rules, "fields[]=Rule%20ID");
  return json({
    airtableOk: true,
    ms: Date.now() - t0,
    queue: { Vuven: qV, Max: qM },
    conflicts: conflictStats.open,
    conflictsStale: conflictStats.stale,
    conflictsLegacy: conflictStats.legacy,
    reviews: revs.length,
    rules: rules.length,
  });
}

// ---------- Router ----------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const route = new URL(req.url).pathname.split("/").filter(Boolean).pop();
  if (!REVIEW_KEY || req.headers.get("x-review-key") !== REVIEW_KEY) {
    return json({ error: "unauthorized" }, 401);
  }
  if (!AIRTABLE_PAT) {
    return json({ error: "Secret fehlt: AIRTABLE_PAT nicht gesetzt." }, 500);
  }
  try {
    // Sonderformat artworks: eigener Datenfluss ohne Figma, siehe SK-Block.
    // "sketches" ist ein Uebergangs-Alias (alte App-Version im Cache) —
    // entfernen, sobald die echte Sketch-App diesen Key uebernimmt.
    const fk = new URL(req.url).searchParams.get("format");
    if (fk === "artworks" || fk === "sketches") {
      if (route === "queue") return await skQueue(req);
      if (route === "review" && req.method === "POST") return await skReview(req);
      if (route === "unreview" && req.method === "POST") return await skUnreview(req);
      if (route === "conflicts") return await skConflicts();
      if (route === "resolve" && req.method === "POST") return await skResolve(req);
      if (route === "rules") return await skRules();
      if (route === "failtags") return await skFailtags();
      if (route === "probe") return await skProbe();
      if (route === "notify" && req.method === "POST") return await skNotifyQueue(req);
      if (route === "remind" && req.method === "POST") return await skRemind(req);
      if (route === "addrule" && req.method === "POST") return await skAddRuleRoute(req);
      return json({ error: `Route /${route} gibt es fuer format=artworks nicht (kein Figma-Sync).` }, 400);
    }
    if (route === "sync" && req.method === "POST") return await sync(req);
    if (route === "syncall" && req.method === "POST") return await syncAll(req);
    if (route === "boardspec") return boardspec();
    if (route === "pending" && req.method === "POST") return await pending(req);
    if (route === "boardsync" && req.method === "POST") return await boardsync(req);
    if (route === "imported") return await imported(req);
    if (route === "boardmap") return await boardmap(req);
    if (route === "setnodes" && req.method === "POST") return await setNodes(req);
    if (route === "ingest" && req.method === "POST") return await ingest(req);
    if (route === "ingestb64" && req.method === "POST") return await ingestB64(req);
    if (route === "videocats") return req.method === "POST" ? await videoCategoryAdd(req) : await videoCategories();
    if (route === "uploadurl" && req.method === "POST") return await uploadUrl(req);
    if (route === "storagegc" && req.method === "POST") return await storageGc(req);
    if (route === "probe") return await probe(req);
    if (route === "layout") return await layout(req);
    if (route === "render") return await render(req);
    if (route === "vocab") return req.method === "POST" ? await addVocab(req) : await vocab();
    if (route === "assign" && req.method === "POST") return await assign(req);
    if (route === "queue") return await queue(req);
    if (route === "counts") return await counts();
    if (route === "review" && req.method === "POST") return await review(req);
    if (route === "unreview" && req.method === "POST") return await unreview(req);
    if (route === "rules") return await rules();
    if (route === "failtags") return await failtags(req);
    if (route === "baseline" && req.method === "POST") return await baseline(req);
    if (route === "rollup") return await rollup();
    if (route === "notify" && req.method === "POST") return await notifyQueue(req);
    return json({ error: "unknown route", route }, 404);
  } catch (e) {
    console.log(`[error] ${String(e)}`);
    return json({ error: String(e) }, 500);
  }
});
