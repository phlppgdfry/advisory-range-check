// Jira issue panel (UI Kit): paste a lockfile, see which dependency versions are shown as safe by mistake.
import React, { useState } from "react";
import ForgeReconciler, {
  Button, DynamicTable, Label, Link, Lozenge, SectionMessage, Select, Stack, Text, TextArea,
} from "@forge/react";
import { invoke } from "@forge/bridge";

const KINDS = ["package-lock.json", "requirements.txt", "composer.lock", "Cargo.lock", "list"].map((k) => ({ label: k, value: k }));
const SEVERITY = { critical: "removed", high: "removed", moderate: "moved", low: "default" };

const App = () => {
  const [kind, setKind] = useState(KINDS[0]);
  const [text, setText] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const scan = async () => {
    setBusy(true);
    setResult(await invoke("scan", { kind: kind.value, text }));
    setBusy(false);
  };

  const rows = (result?.findings || []).map((f, i) => ({
    key: `r${i}`,
    cells: [
      { key: "pkg", content: `${f.package}@${f.version}` },
      { key: "sev", content: <Lozenge appearance={SEVERITY[f.severity] || "default"}>{f.severity}</Lozenge> },
      { key: "adv", content: <Link href={f.url} openNewTab>{f.ghsa}</Link> },
      { key: "shown", content: `page says ${f.displayed}` },
      { key: "fix", content: f.patched },
      { key: "status", content: f.status },
    ],
  }));

  return (
    <Stack space="space.150">
      <Text>
        Paste a lockfile. Each pinned version is checked against the census of GitHub advisories whose page shows a
        still-vulnerable release as safe.
      </Text>
      <Label labelFor="kind">File type</Label>
      <Select id="kind" options={KINDS} value={kind} onChange={setKind} />
      <Label labelFor="lock">Lockfile contents</Label>
      <TextArea id="lock" onChange={(e) => setText(e.target.value)} placeholder="Paste package-lock.json, requirements.txt, composer.lock, Cargo.lock or a list" />
      <Button appearance="primary" onClick={scan} isDisabled={busy || !text.trim()}>{busy ? "Checking…" : "Check dependencies"}</Button>
      {result?.error && <SectionMessage appearance="error"><Text>{result.error}</Text></SectionMessage>}
      {result && !result.error && rows.length === 0 && (
        <SectionMessage appearance="success"><Text>{`${result.checked} pinned versions checked: none is in a range shown as safe by mistake.`}</Text></SectionMessage>
      )}
      {rows.length > 0 && (
        <Stack space="space.100">
          <SectionMessage appearance="warning">
            <Text>{`${rows.length} of ${result.checked} pinned versions are shown as safe on an advisory page but are inside its vulnerable range. Upgrade to the fixed version.`}</Text>
          </SectionMessage>
          <DynamicTable
            head={{ cells: ["Version", "Severity", "Advisory", "Advisory page", "Fixed in", "Census"].map((c, i) => ({ key: `h${i}`, content: c })) }}
            rows={rows}
          />
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
