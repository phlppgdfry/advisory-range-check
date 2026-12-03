// Jira issue panel (UI Kit): scan the issue's lockfile attachments, a public repository, or pasted text,
// then turn the findings into linked remediation issues or a comment. The last scan is stored on the issue.
import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  Button, Heading, Inline, Link, LoadingButton, SectionMessage, Spinner, Stack, Tab, TabList, TabPanel, Tabs,
  Tag, TagGroup, Text, TextArea, Textfield, Label, HelperMessage,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import { Results, ScanProgress, scanUntilComplete } from "./results";

export const DEMO_REPO = "https://github.com/phlppgdfry/advisory-range-check/tree/master/demo";
const EXAMPLE = [
  "# One dependency per line: ecosystem package version (or npm-style name@version)",
  "Packagist codeigniter4/framework 4.7.2",
  "PyPI langflow 1.8.3",
  "Go github.com/bank-vaults/vault-secrets-webhook v1.23.0",
  "lodash@4.17.20",
].join("\n");

const App = () => {
  const [ctx, setCtx] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState(null);
  const [progress, setProgress] = useState(null);
  const [url, setUrl] = useState("");
  // The TextArea stays uncontrolled (UI Kit drops keystrokes on a controlled TextArea); `pasteKey` remounts it
  // with new default text when the user loads the example.
  const [text, setText] = useState("");
  const [pasteKey, setPasteKey] = useState(0);
  const [pasteDefault, setPasteDefault] = useState("");

  useEffect(() => {
    invoke("init").then((d) => {
      setCtx(d);
      if (d.last) setResult(d.last);
    });
  }, []);

  const run = async (payload) => {
    setBusy("scan");
    setNotice(null);
    const r = await scanUntilComplete(invoke, "scan", payload, (partial, p) => { setResult(partial); setProgress(p); });
    setProgress(null);
    setBusy("");
    if (r.error) setNotice({ appearance: "error", text: r.error });
    else setResult(r);
  };

  const createFixes = async () => {
    setBusy("fix");
    const r = await invoke("createFixes", { minSeverity: "high" });
    setBusy("");
    if (r.error) return setNotice({ appearance: "error", text: r.error });
    const refreshed = await invoke("init");
    if (refreshed.last) setResult({ ...result, created: refreshed.last.created });
    setNotice({
      appearance: r.created.length ? "success" : "information",
      created: r.created,
      text: r.created.length
        ? `Created ${r.created.length} linked remediation issue${r.created.length === 1 ? "" : "s"} (drift first, then high and critical).`
        : r.skipped.length ? "Remediation issues already exist for every finding." : "No finding met the threshold (drift, high or critical).",
    });
  };

  const comment = async () => {
    setBusy("comment");
    const r = await invoke("comment");
    setBusy("");
    setNotice(r.error ? { appearance: "error", text: r.error } : { appearance: "success", text: "Summary posted as a comment on this issue." });
  };

  if (!ctx) return <Spinner label="Loading Advisory Range Check" />;
  const known = ctx.attachments.filter((a) => a.known);
  const shown = known.length ? known : ctx.attachments;

  return (
    <Stack space="space.200">
      <Text>
        Finds vulnerable dependency versions, and flags the ones a GitHub advisory page shows as <Link href="https://doi.org/10.5281/zenodo.24747190" openNewTab>safe while they are not</Link>.
      </Text>
      <Tabs id="source" defaultSelected={shown.length ? 0 : 1}>
        <TabList>
          <Tab>{`Attachments${shown.length ? ` (${shown.length})` : ""}`}</Tab>
          <Tab>Repository</Tab>
          <Tab>Paste</Tab>
        </TabList>
        <TabPanel>
          <Stack space="space.100">
            {shown.length ? (
              <>
                <TagGroup>{shown.map((a) => <Tag key={a.id} text={a.filename} />)}</TagGroup>
                <Inline>
                  <LoadingButton appearance="primary" isLoading={busy === "scan"} onClick={() => run({ mode: "attachments", ids: shown.map((a) => a.id) })}>
                    {`Scan ${shown.length === 1 ? shown[0].filename : `${shown.length} files`}`}
                  </LoadingButton>
                </Inline>
              </>
            ) : (
              <Text>
                No lockfile attached yet. Attach package-lock.json, yarn.lock, pnpm-lock.yaml, requirements.txt, poetry.lock, Pipfile.lock,
                composer.lock, Cargo.lock, Gemfile.lock, go.mod or packages.lock.json to this issue, then reopen this panel.
              </Text>
            )}
          </Stack>
        </TabPanel>
        <TabPanel>
          <Stack space="space.100">
            <Label labelFor="repo">Public repository URL</Label>
            <Textfield id="repo" placeholder="https://bitbucket.org/workspace/repo" onChange={(e) => setUrl(e.target.value)} />
            <HelperMessage>Bitbucket Cloud, GitHub or GitLab. Add /src/branch/folder (Bitbucket) or /tree/branch/folder to scan a subfolder.</HelperMessage>
            <Inline space="space.100" alignBlock="center">
              <LoadingButton appearance="primary" isLoading={busy === "scan"} isDisabled={!url.trim()} onClick={() => run({ mode: "repo", url })}>
                Scan repository
              </LoadingButton>
              <Button appearance="subtle" onClick={() => run({ mode: "repo", url: DEMO_REPO })}>Try the demo repository</Button>
            </Inline>
          </Stack>
        </TabPanel>
        <TabPanel>
          <Stack space="space.100">
            <Label labelFor="lock">Lockfile contents or a list</Label>
            <TextArea key={`paste${pasteKey}`} id="lock" defaultValue={pasteDefault} onChange={(e) => setText(e.target.value)} placeholder="Paste any supported lockfile; the type is detected automatically." />
            <Inline space="space.100" alignBlock="center">
              <LoadingButton appearance="primary" isLoading={busy === "scan"} isDisabled={!text.trim()} onClick={() => run({ mode: "paste", text })}>
                Check dependencies
              </LoadingButton>
              <Button appearance="subtle" onClick={() => { setPasteDefault(EXAMPLE); setText(EXAMPLE); setPasteKey(pasteKey + 1); }}>Load example</Button>
            </Inline>
          </Stack>
        </TabPanel>
      </Tabs>

      {progress && <ScanProgress progress={progress} />}

      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Stack space="space.050">
            <Text>{notice.text}</Text>
            {(notice.created || []).map((c) => (
              <Text key={c.key}><Link href={`/browse/${c.key}`}>{c.key}</Link>{` ${c.summary}${c.drift ? " · drift" : ""}`}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {result && (
        <Stack space="space.150">
          <Inline spread="space-between" alignBlock="center">
            <Heading size="small">Last scan</Heading>
            {ctx.issueKey && (result.findings || []).length > 0 && (
              <Inline space="space.100" alignBlock="center">
                <LoadingButton appearance="warning" isLoading={busy === "fix"} onClick={createFixes}>Create fix issues</LoadingButton>
                <LoadingButton isLoading={busy === "comment"} onClick={comment}>Post summary comment</LoadingButton>
              </Inline>
            )}
          </Inline>
          <Results result={result} />
        </Stack>
      )}
    </Stack>
  );
};

ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
