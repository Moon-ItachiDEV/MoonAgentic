// What the diagnostic report and the day's log keep of a secret (audit of 2026-11-25, N9).
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DiagnosticsMonitor } from "../src/diagnostics.ts";
import { AgentSession } from "../src/session.ts";
import { DailyLog, redact } from "../src/supervisor.ts";
import { useCleanup } from "./helpers.ts";

const cleanup = useCleanup();

function makeMonitor(over: Partial<ConstructorParameters<typeof DiagnosticsMonitor>[0]> = {}) {
  const dir = cleanup.dir("moonagentic-diag-");
  const monitor = new DiagnosticsMonitor({
    dataDir: dir,
    logDir: path.join(dir, "logs"),
    worktreesDir: path.join(dir, "worktrees"),
    getAgents: () => [],
    getRunningTurns: () => 0,
    getStartingAgents: () => 0,
    hasLockedProjects: () => false,
    sampleProcesses: async () => [],
    sampleIntervalMs: 0,
    lagCheckMs: 0,
    log: () => undefined,
    error: () => undefined,
    ...over,
  });
  cleanup.add(() => monitor.stop());
  return { dir, monitor };
}

async function runStderrAgent(script: string) {
  const dir = cleanup.dir("moonagentic-stderr-");
  const agent = path.join(dir, "agent.mjs");
  writeFileSync(agent, script);
  let reason: string | undefined;
  const failure = await AgentSession.start({
    launch: { command: process.execPath, args: [agent] },
    cwd: dir,
    previousSessionId: null,
    handlers: {
      onUpdate: () => undefined,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
      onExit: (why) => (reason = why),
    },
  }).then(
    () => "",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  return { failure, reason: reason ?? "", combined: `${failure}${reason ?? ""}` };
}

/** Secrets as tools and agents print them when they fail, none of them real. */
const FORMS: [string, string, string][] = [
  ["mot de passe en paramètre", "connexion refusée password=Hunter2Secret01", "Hunter2Secret01"],
  ["clé d'API en JSON", '{"api_key": "ak_live_Secret02xyz"}', "ak_live_Secret02xyz"],
  ["en-tête Basic", "Authorization: Basic dXNlcjpTZWNyZXQwMw==", "dXNlcjpTZWNyZXQwMw=="],
  [
    "URL avec identifiants",
    "fatal: https://moi:Secret04Pass@git.example.com/x.git",
    "Secret04Pass",
  ],
  ["clé AWS", "InvalidClientTokenId AKIAIOSFODNN7SECRET5", "AKIAIOSFODNN7SECRET5"],
  ["jeton Slack", "invalid_auth xoxb-123456789012-Secret06abcdef", "Secret06abcdef"],
  ["clé Google", "API key not valid AIzaSyD-Secret07abcdefghijklmnopqrstuv", "Secret07abcdefghij"],
  ["jeton GitLab", "401 glpat-Secret08abcdefghij", "Secret08abcdefghij"],
  [
    "JWT",
    "jwt expired eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJTZWNyZXQwOSJ9.c2lnbmF0dXJl",
    "eyJzdWIiOiJTZWNyZXQwOSJ9",
  ],
  ["en-tête x-api-key", "x-api-key: Secret10ApiKeyValue", "Secret10ApiKeyValue"],
  ["paramètre key=", "GET https://api.example.com/v1?key=Secret11Value&a=1", "Secret11Value"],
  ["jeton npm", "npm ERR! npm_Secret12abcdefghijklmnopqrstuvwxyz12", "Secret12abcdefghij"],
];

const EXTRA_FORMS: [string, string, string][] = [
  [
    "JWT après token=",
    "GET /cb?token=eyJhbGciOiJIUzI1NiJ9.eyJwYXlsb2FkIjoxfQ.c2ln",
    "eyJwYXlsb2Fk",
  ],
  ["base64 après token=", "token=abc/Base64+End=", "Base64+End"],
  ["variable AWS", "AWS_SECRET_ACCESS_KEY=fauxSecret13", "fauxSecret13"],
  ["variable de base", "DATABASE_PASSWORD=fauxSecret14", "fauxSecret14"],
  ["variable OpenAI", "OPENAI_API_KEY=fauxSecret15", "fauxSecret15"],
  ["variable JWT", "JWT_SECRET=fauxSecret16", "fauxSecret16"],
  ["variable OAuth", "OAUTH_CLIENT_SECRET=fauxSecret17", "fauxSecret17"],
  ["basic en minuscules", "authorization: basic dXNlcjpTZWNyZXQxOA==", "dXNlcjpTZWNyZXQxOA"],
  ["Authorization: Token", "Authorization: Token fauxSecret19", "fauxSecret19"],
  ["cookie", "Cookie: sid=fauxSecret20; theme=sombre", "fauxSecret20"],
  ["Set-Cookie", "Set-Cookie: sid=fauxSecret21; Path=/", "fauxSecret21"],
  ["entre guillemets", 'password="fauxSecret22"', "fauxSecret22"],
  ["entre apostrophes", "api_key='fauxSecret23'", "fauxSecret23"],
  ["JSON échappé", '{\\"api_key\\":\\"fauxSecret24\\"}', "fauxSecret24"],
  ["objet affiché", "{ api_key: 'fauxSecret25' }", "fauxSecret25"],
  ["en-tête en JSON", '{"x-api-key": "fauxSecret26"}', "fauxSecret26"],
  ["adresse sans utilisateur", "redis://:fauxSecret27@cache:6379", "fauxSecret27"],
  ["@ dans le mot de passe", "https://moi:faux@Secret28@hote/x", "Secret28"],
  ["clé Stripe", "sk_live_fauxSecret29", "fauxSecret29"],
  ["clé Stripe de test", "sk_test_fauxSecret30", "fauxSecret30"],
  ["--token", "vercel deploy --token fauxSecret31", "fauxSecret31"],
  ["--password", "mysql --user root --password fauxSecret32 base", "fauxSecret32"],
  [
    "commande d'un skill",
    "Skills : « npx skills add x --api-key fauxSecret33 » lancée dans /projet",
    "fauxSecret33",
  ],
  [
    "adresse d'un artefact",
    "Failed to load resource: http://192.168.1.20:4317/api/artifacts/fauxTicket34abc/index.html",
    "fauxTicket34abc",
  ],
  ["--token=", "cmd --token=fauxSecret50", "fauxSecret50"],
  ["--ticket=", "cmd --ticket=fauxSecret51", "fauxSecret51"],
  ["--password=", "psql --password=fauxSecret52", "fauxSecret52"],
  ["--api-key=", "tool --api-key=fauxSecret53", "fauxSecret53"],
  ["cookie en JSON", '{"cookie": "sid=fauxSecret54; a=b"}', "fauxSecret54"],
  ["Set-Cookie en JSON", '{"Set-Cookie": "session=fauxSecret55; HttpOnly"}', "fauxSecret55"],
  ["cookie en JSON échappé", '{\\"cookie\\":\\"sid=fauxSecret56\\"}', "fauxSecret56"],
  ["guillemet échappé", '{"password": "my\\"fauxSecret57"}', "fauxSecret57"],
  ["apostrophe échappée", "{ password: 'it\\'sfauxSecret58' }", "fauxSecret58"],
  ["guillemet en JSON échappé", '{\\"password\\":\\"my\\\\\\"fauxSecret59\\"}', "fauxSecret59"],
  ["Authorization: OAuth", "Authorization: OAuth fauxSecret60", "fauxSecret60"],
  ["Authorization: ApiKey", "Authorization: ApiKey fauxSecret61", "fauxSecret61"],
  ["Authorization: Bot", "Authorization: Bot fauxSecret62", "fauxSecret62"],
  ["après \\n échappé", JSON.stringify("erreur\npassword=fauxSecret63"), "fauxSecret63"],
  ["après \\n en variable", JSON.stringify("x\nOPENAI_API_KEY=fauxSecret64"), "fauxSecret64"],
  ["guillemet jamais fermé", "password: 'fauxSecret65 et la suite", "fauxSecret65"],
  ["nom contenant password", "PGPASSWORD=fauxSecret66 psql", "fauxSecret66"],
];

describe("redact secret masking", () => {
  it("masks every known secret form and keeps surrounding context readable", () => {
    for (const [label, line, secret] of [...FORMS, ...EXTRA_FORMS]) {
      expect(redact(line), label).not.toContain(secret);
    }
    for (const [input, expected] of [
      [
        "http://h:1/#token=AbC-123_x ticket=xyz Bearer abcdefghijklmnop12 ghp_abcdef123456 sk-ant-abcdefghijkl123",
        "http://h:1/#token=… ticket=… Bearer … ghp_… sk-ant-…",
      ],
      [
        "fatal: https://moi:Secret04Pass@git.example.com/x.git",
        "fatal: https://moi:…@git.example.com/x.git",
      ],
      ['{"api_key": "ak_live_1", "model": "m1"}', '{"api_key": "…", "model": "m1"}'],
      ['{\\"api_key\\":\\"fauxSecret24\\"}', '{\\"api_key\\":\\"…\\"}'],
      ["Cookie: sid=fauxSecret20; theme=sombre", "Cookie: …"],
      ["https://moi:faux@Secret28@hote/x", "https://moi:…@hote/x"],
      ["mysql --user root --password fauxSecret32 base", "mysql --user root --password … base"],
      [
        'gh auth login --with-token --hostname "x.com"',
        'gh auth login --with-token --hostname "x.com"',
      ],
      ["git push --no-password origin", "git push --no-password origin"],
      [
        "http://h:4317/api/artifacts/fauxTicket35/a/b.html",
        "http://h:4317/api/artifacts/…/a/b.html",
      ],
      ["cmd --token=fauxSecret50 --verbose", "cmd --token=… --verbose"],
      ['{\\"cookie\\":\\"sid=fauxSecret56\\"}', '{\\"cookie\\":\\"…\\"}'],
      ['{"password": "my\\"fauxSecret57", "u": "moi"}', '{"password": "…", "u": "moi"}'],
      ["Authorization: OAuth fauxSecret60", "Authorization: OAuth …"],
      [JSON.stringify("erreur\npassword=fauxSecret63\nsuite"), '"erreur\\npassword=…\\nsuite"'],
      ['{"Authorization":"Bearer abc123456","model":"m1"}', '{"Authorization":"…","model":"m1"}'],
      ['{"h":"Bearer abc123456","model":"m1"}', '{"h":"Bearer …","model":"m1"}'],
    ] as [string, string][]) {
      expect(redact(input), input).toBe(expected);
    }
  });

  it("leaves non-secrets intact and masks values > 4096 chars idempotently", () => {
    for (const line of [
      "Basic authentication refused",
      "ws://127.0.0.1:4747/ws ouvert",
      "git@github.com:moi/projet.git",
      "monkey=banane",
      "http://localhost:4747?email=alice@example.com",
      "status: 200 en 12 ms",
      '{"url":"http://localhost:4747","email":"alice@example.com"}',
      "url=http://127.0.0.1:4747&email=alice@example.com",
      "my-password-reset est arrivé",
    ]) {
      expect(redact(line), line).toBe(line);
    }
    const long = "abcdefghij".repeat(500);
    for (const line of [
      `API_TOKEN=${long}`,
      `{"password":"${long}"}`,
      `--secret='${long}' --verbose`,
    ]) {
      const once = redact(line);
      expect(once).not.toContain("abcdefghij");
      expect(redact(once)).toBe(once);
    }
  });

  it("avoids catastrophic backtracking on pathological 256 KiB inputs", () => {
    const LONG = 256 * 1024;
    for (const piece of [
      "a.",
      "eyJ-",
      "a://",
      "key=",
      'password="',
      "Authorization: ",
      "Bearer ",
      "--token ",
      "/api/artifacts/",
      'password="a',
      "--password=",
      "\\npassword=",
      '{"cookie":"',
      'password=\\"a\\\\',
      "Authorization: OAuth ",
      "http://a:b",
    ]) {
      const started = performance.now();
      redact(piece.repeat(Math.ceil(LONG / piece.length)));
      expect(performance.now() - started, piece).toBeLessThan(400);
    }
  });
});

describe("diagnostics monitor and agent stderr redaction", () => {
  it("strips secrets from daily logs and reports, and masks UI errors when locked", async () => {
    const logDir = path.join(cleanup.dir("moonagentic-log-"), "logs");
    const log = new DailyLog(logDir);
    const { monitor } = makeMonitor({
      logDir,
      log: (l) => log.write(l),
      error: (l) => log.write(l),
    });
    monitor.recordSlow("agent-exit", `claude arrêté : ${FORMS.map((f) => f[1]).join(" ")}`);
    const { text } = await monitor.buildReport();
    const file = readFileSync(log.file(), "utf8");
    expect(FORMS.filter(([, , s]) => text.includes(s)).map(([l]) => l)).toEqual([]);
    expect(FORMS.filter(([, , s]) => file.includes(s)).map(([l]) => l)).toEqual([]);

    let locked = false;
    const { monitor: lockMon } = makeMonitor({ hasLockedProjects: () => locked });
    lockMon.recordClientError(
      { source: "ui", message: "Impossible d'afficher le fil « Rachat de la société X »" },
      "ordinateur",
    );
    locked = true;
    const lockedReport = await lockMon.buildReport();
    expect(lockedReport.text).toContain("Journaux bruts masqués");
    expect(lockedReport.text).not.toContain("Rachat de la société X");
  });

  it("rate-limits client errors lazily, masks secrets straddling cutoffs, and keeps spaceless prefixes", async () => {
    const { monitor } = makeMonitor();
    for (let n = 0; n < 30; n++) monitor.recordClientError({ message: `erreur ${n}` }, "ordi");
    let read = 0;
    expect(
      monitor.recordClientError(
        {
          get message() {
            read++;
            return "x".repeat(1_000_000);
          },
        },
        "ordi",
      ),
    ).toBe(false);
    expect(read).toBe(0);

    const { monitor: cut } = makeMonitor();
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJmYXV4U2VjcmV0MzEiOjF9.c2lnbmF0dXJl";
    cut.recordSlow("agent-exit", `${"x".repeat(270)} ${jwt}`);
    cut.recordClientError({ message: "erreur", route: `/t/${"y".repeat(60)}/${jwt}` }, "ordi");
    expect((await cut.buildReport()).text).not.toContain("eyJmYXV4U2VjcmV0MzEi");

    const { monitor: longMon } = makeMonitor();
    expect(
      longMon.recordClientError(
        { message: `{"error":"${"e".repeat(3000)}"}`, route: `/t/${"r".repeat(700)}` },
        "ordi",
      ),
    ).toBe(true);
    const { text } = await longMon.buildReport();
    expect(text).toContain('{"error":"eee');
    expect(text).toContain("/t/rrr");
  });

  it("masks secrets in truncated and split-write agent stderr", async () => {
    const tail = await runStderrAgent(`
      for (let n = 0; n < 60; n++) console.error("ligne " + n + " " + "z".repeat(80));
      console.error("OPENAI_API_KEY=fauxSecret32 refusée");
      process.exit(3);
    `);
    expect(tail.failure).not.toContain("fauxSecret32");
    expect(tail.reason).not.toContain("fauxSecret32");
    expect(tail.combined).toContain("OPENAI_API_KEY=…");

    const split = await runStderrAgent(`
      process.stderr.write("y".repeat(1997) + " ghp_fauxSecret67");
      setTimeout(() => {
        process.stderr.write("fauxSecret68 fin\\nderniere ligne\\n");
        setTimeout(() => process.exit(3), 50);
      }, 150);
    `);
    expect(split.combined).not.toContain("fauxSecret68");
    expect(split.combined).not.toContain("fauxSecret67");
    expect(split.combined).toContain("derniere ligne");
  });
});
