// Shared UI Kit pieces for the issue panel and the overview page: the scan result, the upgrade plan
// and the explanation of "drift". Only @forge/react components are used (UI Kit renders no HTML).
import React, { useState } from "react";
import {
  Badge, Box, DynamicTable, Heading, Inline, Link, Lozenge, SectionMessage, Stack, Strong, Text, Toggle, Tooltip, Label, xcss,
} from "@forge/react";

/**
 * Run a scan and, while advisories are still waiting for their details, run it again: every call may make
 * only 100 outbound requests, but details are cached, so each round inspects the next batch. Stops when
 * everything is inspected, when a round makes no progress, or after `maxRounds`.
 */
export async function scanUntilComplete(invoke, name, payload, onProgress, maxRounds = 15) {
  let r = await invoke(name, payload);
  let last = Infinity;
  for (let round = 1; !r.error && r.pending > 0 && r.pending < last && round < maxRounds; round++) {
    last = r.pending;
    onProgress({ ...r, errors: (r.errors || []).filter((e) => !e.includes("not inspected")) }, { pending: r.pending, total: r.counts?.advisories || 0, round });
    r = await invoke(name, payload);
  }
  return r;
}

/** Progress note shown between scan rounds. */
export const ScanProgress = ({ progress }) => (
  <SectionMessage appearance="information" title="Inspecting advisory details">
    <Text>{`${progress.total - progress.pending} of ${progress.total} advisories inspected (round ${progress.round}). Each round may make 100 requests; details are cached, so the scan continues where it stopped.`}</Text>
  </SectionMessage>
);

const SEVERITY = { critical: "removed", high: "removed", moderate: "moved", medium: "moved", low: "default", unknown: "default" };

const tile = xcss({
  backgroundColor: "color.background.neutral.subtle",
  borderColor: "color.border",
  borderStyle: "solid",
  borderWidth: "border.width",
  borderRadius: "border.radius",
  padding: "space.100",
  minWidth: "88px",
});

/** A small number tile: big value, label under it. */
export const Stat = ({ value, label, appearance = "default" }) => (
  <Box xcss={tile}>
    <Stack space="space.025" alignInline="center">
      <Badge appearance={appearance} max={9999}>{value}</Badge>
      <Text size="small">{label}</Text>
    </Stack>
  </Box>
);

/** The verdict lozenge for one finding. */
export const Evidence = ({ f }) => {
  if (f.census?.confirmed) {
    return (
      <Tooltip content="The census checked the fix's code lines at this release tag: the fix is missing.">
        <Lozenge appearance="removed" isBold>Drift · confirmed in code</Lozenge>
      </Tooltip>
    );
  }
  if (f.census?.verdict === "machine_too_wide") {
    return (
      <Tooltip content="Git history shows this release already contains the fix: here the machine range is too wide.">
        <Lozenge appearance="moved">Drift · machine too wide</Lozenge>
      </Tooltip>
    );
  }
  if (f.drift) {
    return (
      <Tooltip content="The advisory page does not list this version, but the advisory's machine range does. Treat as vulnerable.">
        <Lozenge appearance="new" isBold>Drift · page says safe</Lozenge>
      </Tooltip>
    );
  }
  return <Lozenge appearance="default">Page agrees</Lozenge>;
};

/** One-paragraph explanation, shown whenever drift is found. */
export const DriftExplainer = ({ count }) => (
  <SectionMessage appearance="warning" title={`${count} finding${count === 1 ? "" : "s"} the advisory page shows as safe`}>
    <Text>
      Each GitHub advisory stores its affected versions twice: a <Strong>machine range</Strong> (read by Dependabot and OSV.dev) and the{" "}
      <Strong>"Affected versions" text on the advisory page</Strong> (also used by GitHub's REST API filter). For these versions the two
      disagree: the page says not affected, the data says affected. Anyone triaging from the page would close the ticket. Upgrade instead.
    </Text>
  </SectionMessage>
);

/** Scan result: summary tiles, drift explainer, findings table with a drift-only filter, and the upgrade plan. */
export const Results = ({ result }) => {
  const [onlyDrift, setOnlyDrift] = useState(false);
  if (!result) return null;
  const c = result.counts || {};
  const findings = (result.findings || []).filter((f) => !onlyDrift || f.drift);

  const rows = findings.map((f, i) => ({
    key: `f${i}`,
    cells: [
      { key: "dep", content: <Text><Strong>{f.package}</Strong>{` ${f.version}`}</Text> },
      { key: "adv", content: <Link href={f.url} openNewTab>{f.id}</Link> },
      { key: "sev", content: <Lozenge appearance={SEVERITY[f.severity] || "default"}>{f.severity}</Lozenge> },
      { key: "shown", content: <Text size="small">{f.displayed || "—"}</Text> },
      { key: "machine", content: <Text size="small">{f.machine || "—"}</Text> },
      { key: "fix", content: <Text>{f.patched || "none yet"}</Text> },
      { key: "ev", content: <Evidence f={f} /> },
    ],
  }));

  const upgrades = [...(result.upgrades || [])].sort((a, b) => Number(b.drift) - Number(a.drift));
  const upgradeRows = upgrades.map((u, i) => ({
    key: `u${i}`,
    cells: [
      { key: "dep", content: <Text><Strong>{u.package}</Strong></Text> },
      { key: "eco", content: <Text size="small">{u.ecosystem}</Text> },
      { key: "from", content: <Text>{u.version}</Text> },
      { key: "to", content: u.to ? <Lozenge appearance="success">{u.to}</Lozenge> : <Text>no fix yet</Text> },
      { key: "n", content: <Text>{String(u.advisories)}</Text> },
      { key: "d", content: u.drift ? <Lozenge appearance="new">drift</Lozenge> : <Text>—</Text> },
      { key: "issue", content: result.created?.[`${u.ecosystem}|${u.package}|${u.version}`] ? <Text>{result.created[`${u.ecosystem}|${u.package}|${u.version}`]}</Text> : <Text>—</Text> },
    ],
  }));

  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap>
        <Stat value={result.checked || 0} label="checked" />
        <Stat value={c.vulnerableDeps || 0} label="vulnerable" appearance={c.vulnerableDeps ? "important" : "default"} />
        <Stat value={c.critical || 0} label="critical" appearance={c.critical ? "important" : "default"} />
        <Stat value={c.high || 0} label="high" />
        <Stat value={c.drift || 0} label="drift" appearance={c.drift ? "primary" : "default"} />
        <Stat value={c.confirmed || 0} label="confirmed" appearance={c.confirmed ? "primary" : "default"} />
      </Inline>
      {result.origin && (
        <Text size="small">{`Source: ${result.origin}${result.at ? ` · ${new Date(result.at).toLocaleString()}` : ""}${(result.sources || []).length ? ` · ${(result.sources || []).map((s) => `${s.name} (${s.label}, ${s.count})`).join("; ")}` : ""}`}</Text>
      )}
      {(result.errors || []).map((e, i) => (
        <SectionMessage key={`e${i}`} appearance="information"><Text>{e}</Text></SectionMessage>
      ))}
      {c.drift > 0 && <DriftExplainer count={c.drift} />}
      {result.checked > 0 && !(result.findings || []).length && (
        <SectionMessage appearance="success" title="No known advisory">
          <Text>{`${result.checked} pinned versions checked against OSV.dev and the census: none is affected by a known advisory.`}</Text>
        </SectionMessage>
      )}
      {(result.findings || []).length > 0 && (
        <Stack space="space.100">
          <Inline spread="space-between" alignBlock="center">
            <Heading size="small">{`Findings (${(result.findings || []).length}${result.more ? ` of ${result.findings.length + result.more}` : ""})`}</Heading>
            <Inline space="space.050" alignBlock="center">
              <Label labelFor="onlyDrift">Only drift</Label>
              <Toggle id="onlyDrift" isChecked={onlyDrift} onChange={() => setOnlyDrift(!onlyDrift)} />
            </Inline>
          </Inline>
          <DynamicTable
            head={{ cells: ["Dependency", "Advisory", "Severity", "Page shows", "Actually affected", "Fixed in", "Verdict"].map((t, i) => ({ key: `h${i}`, content: t })) }}
            rows={rows}
            rowsPerPage={10}
            emptyView="No drift in this scan."
          />
          <Heading size="small">Upgrade plan</Heading>
          <DynamicTable
            head={{ cells: ["Package", "Ecosystem", "Installed", "Upgrade to", "Advisories", "Drift", "Fix issue"].map((t, i) => ({ key: `u${i}`, content: t })) }}
            rows={upgradeRows}
            rowsPerPage={10}
          />
        </Stack>
      )}
    </Stack>
  );
};
