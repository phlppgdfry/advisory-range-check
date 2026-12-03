// Jira global page "Advisory Range Check": what drift is, the census behind it, a one-version check
// and a repository scan that needs no issue.
import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  BarChart, DonutChart, Inline, Label, Link, LoadingButton, Button, SectionMessage, Select, Spinner, Stack,
  Text, Textfield, Strong, Box, xcss, Tabs, TabList, Tab, TabPanel,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import { Results, ScanProgress, Stat, scanUntilComplete } from "./results";

const DEMO_REPO = "https://github.com/phlppgdfry/advisory-range-check/tree/master/demo";
const ECOSYSTEMS = ["npm", "PyPI", "Packagist", "Go", "RubyGems", "NuGet", "crates.io"].map((e) => ({ label: e, value: e }));
const card = xcss({ padding: "space.200", borderColor: "color.border", borderStyle: "solid", borderWidth: "border.width", borderRadius: "border.radius" });

const App = () => {
  const [stats, setStats] = useState(null);
  const [eco, setEco] = useState(ECOSYSTEMS[2]);
  const [pkg, setPkg] = useState("");
  const [ver, setVer] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(null);

  useEffect(() => { invoke("init").then((d) => setStats(d.stats)); }, []);

  const go = async (name, payload, origin) => {
    setBusy(name);
    setError("");
    const stamp = (r) => ({ ...r, origin: r.origin || origin, at: new Date().toISOString() });
    const r = await scanUntilComplete(invoke, name, payload, (partial, p) => { setResult(stamp(partial)); setProgress(p); });
    setProgress(null);
    setBusy("");
    if (r.error) setError(r.error);
    else setResult(stamp(r));
  };

  if (!stats) return <Spinner label="Loading" />;
  const byEco = Object.entries(stats.byEcosystem).map(([ecosystem, records]) => ({ ecosystem, records })).sort((a, b) => b.records - a.records);
  const verdicts = [
    { label: "Stale page (git)", value: stats.staleDisplay },
    { label: "Machine too wide (git)", value: stats.machineTooWide },
    { label: "Undecided", value: stats.records - stats.staleDisplay - stats.machineTooWide },
  ];

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Text>
          A GitHub security advisory stores its affected versions twice: a <Strong>machine range</Strong> that Dependabot and OSV.dev read,
          and the <Strong>"Affected versions" text on the advisory page</Strong> that people read and GitHub's REST API filters on. When the
          two disagree, a vulnerable release looks safe. This app finds those releases in your dependencies, live, for any package.
        </Text>
      </Stack>

      <Inline space="space.100" shouldWrap>
        <Stat value={stats.records} label="advisory records in drift" />
        <Stat value={stats.gapReleases} label="releases shown safe" />
        <Stat value={stats.confirmed} label="confirmed in code" appearance="primary" />
        <Stat value={stats.confirmedBySeverity.critical || 0} label="confirmed critical" appearance="important" />
      </Inline>

      <Inline space="space.200" shouldWrap>
        <Box xcss={card}>
          <BarChart data={byEco} xAccessor="ecosystem" yAccessor="records" title="Census records by ecosystem" width={420} height={260} hideMenu />
        </Box>
        <Box xcss={card}>
          <DonutChart data={verdicts} labelAccessor="label" valueAccessor="value" colorAccessor="label" title="What git history says" width={360} height={260} hideMenu />
        </Box>
      </Inline>
      <Text size="small">
        Census of the GitHub Advisory Database: <Link href="https://doi.org/10.5281/zenodo.24747190" openNewTab>paper (doi:10.5281/zenodo.24747190)</Link> ·{" "}
        <Link href="https://www.kaggle.com/datasets/phlppgdfry/ghsa-displayed-vs-machine-version-ranges" openNewTab>open data</Link>.
      </Text>

      <Box xcss={card}>
        <Tabs id="mode">
          <TabList>
            <Tab>Check one version</Tab>
            <Tab>Scan a repository</Tab>
          </TabList>
          <TabPanel>
            <Stack space="space.100">
              <Inline space="space.100" shouldWrap alignBlock="end">
                <Stack space="space.050"><Label labelFor="eco">Ecosystem</Label><Select id="eco" options={ECOSYSTEMS} value={eco} onChange={setEco} /></Stack>
                <Stack space="space.050"><Label labelFor="pkg">Package</Label><Textfield id="pkg" placeholder="codeigniter4/framework" onChange={(e) => setPkg(e.target.value)} /></Stack>
                <Stack space="space.050"><Label labelFor="ver">Version</Label><Textfield id="ver" placeholder="4.7.2" onChange={(e) => setVer(e.target.value)} /></Stack>
              </Inline>
              <Inline space="space.100" alignBlock="center">
                <LoadingButton appearance="primary" isLoading={busy === "check"} isDisabled={!pkg.trim() || !ver.trim()}
                  onClick={() => go("check", { ecosystem: eco.value, package: pkg, version: ver }, `${pkg}@${ver} (${eco.value})`)}>Check</LoadingButton>
                <Button appearance="subtle" onClick={() => go("check", { ecosystem: "Packagist", package: "codeigniter4/framework", version: "4.7.2" }, "codeigniter4/framework@4.7.2 (Packagist)")}>
                  Try codeigniter4/framework 4.7.2
                </Button>
              </Inline>
            </Stack>
          </TabPanel>
          <TabPanel>
            <Stack space="space.100">
              <Label labelFor="url">Public repository URL (Bitbucket Cloud, GitHub or GitLab)</Label>
              <Textfield id="url" placeholder="https://bitbucket.org/workspace/repo" onChange={(e) => setUrl(e.target.value)} />
              <Inline space="space.100" alignBlock="center">
                <LoadingButton appearance="primary" isLoading={busy === "scan"} isDisabled={!url.trim()} onClick={() => go("scan", { mode: "repo", url })}>Scan</LoadingButton>
                <Button appearance="subtle" onClick={() => go("scan", { mode: "repo", url: DEMO_REPO })}>Try the demo repository</Button>
              </Inline>
            </Stack>
          </TabPanel>
        </Tabs>
      </Box>

      {busy && <Spinner label="Checking" />}
      {progress && <ScanProgress progress={progress} />}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {result && <Results result={result} />}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
