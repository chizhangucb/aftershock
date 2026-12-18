'use client';

import { useEffect, useState } from 'react';
import { STATION_ID, pname, type Pack } from '@/lib/domain';

export type DataPanel = 'import' | 'export';

const OUT = './dataset';
export const importCommand = (station: string) => `aftershock import-hub <repo_id> --station ${station}`;
export const exportCommand = (packId: string, station: string, dropIntervention: boolean) =>
  `aftershock export --pack ${packId} --station ${station} --out ${OUT}${dropIntervention ? ' --drop-intervention' : ''}`;
/** The name `aftershock export` gives the dataset it writes. */
export const exportName = (packId: string) => `pack-${packId.slice(0, 8)}`;
export const lerobotTrainCommand = (packId: string) =>
  `lerobot-train --dataset.repo_id=aftershock/${exportName(packId)} --dataset.root=${OUT} --policy.path=lerobot/smolvla_base --policy.push_to_hub=false --output_dir=outputs/train/${exportName(packId)} --job_name=${exportName(packId)}`;
export const openpiTrainCommand = (packId: string) =>
  `uv run scripts/compute_norm_stats.py --config-name <your_config>\nuv run scripts/train.py <your_config> --exp-name=${exportName(packId)}`;

const COPIED_MS = 1500;

function Command({ id, text }: { id: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <>
      <pre className="mono" id={id}>
        {text}
      </pre>
      <button type="button" data-copy={id} onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}>
        {copied ? 'Copied' : 'Copy'}
      </button>
    </>
  );
}

const KEY_NOTE = 'Set AFTERSHOCK_URL to this address and AFTERSHOCK_API_KEY to your key from My account first.';

/** The Import and Export panels of the pack menu: the command lines of the aftershock CLI, ready to copy. */
export function DataMenu({ panel, pack }: { panel: DataPanel; pack: Pack }) {
  const [drop, setDrop] = useState(false);
  // The panel sits in the 250px run list; .logmenu alone would make it 380px wide.
  const fit = { width: 'auto' };
  if (panel === 'import') {
    return (
      <div className="menu pmenu logmenu" id="datamenu" style={fit} role="group" aria-label="Import a dataset" onClick={(e) => e.nativeEvent.stopPropagation()}>
        <span className="mlabel first">Import a LeRobot dataset from the Hugging Face Hub</span>
        <Command id="cmd-import" text={importCommand(STATION_ID)} />
        <p className="muted">Each episode becomes a run, in a pack named after the dataset. {KEY_NOTE}</p>
      </div>
    );
  }
  const id = pack.id;
  return (
    <div className="menu pmenu logmenu" id="datamenu" style={fit} role="group" aria-label="Export this pack" onClick={(e) => e.nativeEvent.stopPropagation()}>
      <span className="mlabel first">{`Export ${pname(pack)} · ${pack.day} as a LeRobot dataset`}</span>
      {id ? (
        <>
          <div className="robots" role="radiogroup" aria-label="Intervention column">
            <button type="button" role="radio" className={drop ? 'chip' : 'chip on'} aria-checked={!drop} data-intervention="keep" onClick={() => setDrop(false)}>
              Keep intervention column
            </button>
            <button type="button" role="radio" className={drop ? 'chip on' : 'chip'} aria-checked={drop} data-intervention="drop" onClick={() => setDrop(true)}>
              Drop it (merges with demos)
            </button>
          </div>
          <Command id="cmd-export" text={exportCommand(id, STATION_ID, drop)} />
          <p className="muted">Runs that arrived from the logger or an import are exported; they carry the files. {KEY_NOTE}</p>
          <span className="mlabel">Train SmolVLA with LeRobot</span>
          <Command id="cmd-lerobot" text={lerobotTrainCommand(id)} />
          <span className="mlabel">Train pi0.5 with openpi</span>
          <Command id="cmd-openpi" text={openpiTrainCommand(id)} />
        </>
      ) : (
        <p className="muted">This pack is still being saved. Open the menu again in a moment.</p>
      )}
    </div>
  );
}
