'use client';

import { useEffect, useRef } from 'react';
import { ruleLines, type PlannerSetup } from '@/lib/domain';
import { useAppState, useDispatch } from '@/lib/store';

const RULE_AGREE_TITLE = 'Labeled runs where this rule switches within 0.3 s of the label';

function KeyField({ llm, name }: { llm: number; name: string }) {
  const dispatch = useDispatch();
  const input = useRef<HTMLInputElement>(null);
  // The key goes to the server, which keeps only its hash; app state never holds it.
  const save = () => {
    const key = input.current?.value.trim();
    if (key) dispatch({ type: 'planner/saveKey', llm, key });
  };
  return (
    <span className="pkey">
      <input id="pkin" ref={input} type="password" placeholder={`Paste ${name} API key`} autoComplete="off" autoFocus onKeyDown={(e) => e.key === 'Enter' && save()} />
      <button type="button" className="pbtn" data-pks={llm} onClick={save}>
        Save
      </button>
    </span>
  );
}

function Llms({ planner }: { planner: PlannerSetup }) {
  const dispatch = useDispatch();
  return (
    <ul id="pllm">
      {planner.llm.map((m, i) => (
        <li key={m.name}>
          <b>{m.name}</b>
          {m.connected ? (
            <span className="pst">
              Connected<small>{`${m.cost} est.`}</small>
            </span>
          ) : planner.keyFor === i ? (
            <KeyField llm={i} name={m.name} />
          ) : (
            <button type="button" className="pbtn" data-pk={i} onClick={() => dispatch({ type: 'planner/askKey', llm: i })}>
              Add API key
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Rules({ planner, subtasks, labeledRuns }: { planner: PlannerSetup; subtasks: readonly string[]; labeledRuns: number }) {
  const dispatch = useDispatch();
  const generate = (label: string) => (
    <button type="button" className="pbtn" data-rg="" onClick={() => dispatch({ type: 'planner/regenerate' })}>
      {label}
    </button>
  );
  const importScript = (label: string) => (
    <button type="button" className="pbtn" data-ri="" onClick={() => dispatch({ type: 'planner/importRules' })}>
      {label}
    </button>
  );

  const station = useAppState((s) => s.station.name);
  // B7. The agreement number is the server's, over every labelled run of the packs that are not examples; asked each time Run shows.
  const agreement = useAppState((s) => s.review.agreement);
  const onRun = useAppState((s) => s.ready && s.route === 'run');
  useEffect(() => {
    if (!onRun) return;
    let current = true;
    fetch('/api/review/agreement')
      .then((r) => (r.ok ? (r.json() as Promise<{ agreement: { subtask: string; agree: number; total: number }[] }>) : null))
      .then((body) => current && body && dispatch({ type: 'server/agreement', agreement: body.agreement }))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [onRun, dispatch]);
  if (planner.gen) return <div className="prow muted">{`Writing rules from ${labeledRuns} labeled runs…`}</div>;
  if (planner.rules === 'agent')
    return (
      <>
        <ul className="prl">
          {ruleLines(subtasks, agreement).map((line, j) => (
            <li key={j}>
              <b>
                <i className={`sw t${j % 8}`} />
                {line.subtask}
              </b>
              <span>{line.ends}</span>
              <small id={`ragree${j}`} title={RULE_AGREE_TITLE}>{line.agree}</small>
            </li>
          ))}
        </ul>
        <div className="prow">
          <span className="muted">{`Written by the agent from your subtasks and ${labeledRuns} labeled runs`}</span>
          <span className="grow" />
          {generate('Regenerate')}
          {importScript('Import script')}
        </div>
      </>
    );
  if (planner.rules === 'file')
    return (
      <div className="prow">
        <span className="mono">planner_rules.py</span>
        <span className="muted">imported · next_subtask(state, subtask)</span>
        <span className="grow" />
        {importScript('Replace')}
        {generate('Generate instead')}
      </div>
    );
  return (
    <div className="prow">
      {generate('Generate from subtasks')}
      {importScript('Import script')}
      <span className="muted">{`or ask your agent: "write planner rules for ${station}"`}</span>
    </div>
  );
}

export function PlannerPanel({ hidden, subtasks, labeledRuns }: { hidden: boolean; subtasks: readonly string[]; labeledRuns: number }) {
  const planner = useAppState((s) => s.planner);
  return (
    <details className="crit" id="plan" hidden={hidden}>
      <summary>Planner</summary>
      <p className="muted pdesc">
        A planner sits on top of the VLA model. During a run it picks the next subtask and tells the VLA what to do now, for example &quot;grasp&quot; after &quot;reach&quot;, while the VLA
        moves the arm. It works with VLA models trained on subtask prompts.
      </p>
      <div className="cgrp">
        <h4>LLM</h4>
        <p className="muted psub">Looks at the cameras about once a second and picks the subtask from the subtask descriptions in Station.</p>
        <Llms planner={planner} />
      </div>
      <div className="cgrp">
        <h4>Rules</h4>
        <p className="muted psub">A script that checks the gripper and joints every frame. Fast, free, no model calls.</p>
        <div id="prules">
          <Rules planner={planner} subtasks={subtasks} labeledRuns={labeledRuns} />
        </div>
      </div>
    </details>
  );
}
