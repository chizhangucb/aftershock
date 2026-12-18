'use client';

import { UNLABELED, failSubtask, fs, type Run, type RunLabels } from '@/lib/domain';
import type { RunReview } from '@/lib/contract';
import { useDispatch } from '@/lib/store';
import { Dropdown, type MenuKey } from './Dropdown';

const Nums = ({ a, b }: { a: number; b: number }) => (
  <>
    <td>{fs(a)}</td>
    <td>{fs(b)}</td>
    <td>{fs(b - a)}</td>
    <td className="fr">{`${b - a} f`}</td>
  </>
);

interface Props {
  run: Run;
  labels: RunLabels;
  review?: RunReview;
  subtasks: readonly string[];
  reasons: readonly string[];
  open: MenuKey | null;
  adding: readonly MenuKey[];
  onToggle: (k: MenuKey) => void;
  onAdd: (k: MenuKey) => void;
  /** The panel is drawn afresh: menus close and half-typed names are dropped. `from` names the dropdown that keeps the focus. */
  onReset: (from?: MenuKey) => void;
}

export function EditPanel({ run, labels, review, subtasks, reasons, open, adding, onToggle, onAdd, onReset }: Props) {
  const dispatch = useDispatch();
  const menu = (k: 'r' | number) => ({
    k,
    open: open === k,
    adding: adding.includes(k),
    onToggle: () => onToggle(k),
    onAdd: () => onAdd(k),
    onCancel: () => onReset(),
  });

  return (
    <>
      <table className="et">
        <thead>
          <tr>
            <th></th>
            <th>Start</th>
            <th>End</th>
            <th>Length</th>
            <th className="fr">Frames</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {labels.drive.map((d, i) => (
            <tr key={'d' + i}>
              <td>
                <i className={`sw ${d[0]}`} />
                {d[0] === 'b' ? 'Policy' : 'Rescue'}
              </td>
              <Nums a={d[1]} b={d[2]} />
              <td></td>
            </tr>
          ))}
          <tr className="sub">
            <th colSpan={6}>Subtasks</th>
          </tr>
          {labels.task.map((d, i) => (
            <tr key={'t' + i}>
              <td>
                <span className="tcell">
                  <i className={d[0] === UNLABELED ? 'sw' : `sw t${i % 8}`} />
                  <Dropdown
                    {...menu(i)}
                    val={d[0]}
                    opts={subtasks}
                    add="Add subtask"
                    empty="Pick a subtask"
                    onPick={(name) => {
                      dispatch({ type: 'review/pickSubtask', seg: i, name });
                      onReset(i);
                    }}
                  />
                  {review?.task[i]?.state === 'proposed' && d[0] !== UNLABELED && <span className="tag ptag">proposed</span>}
                </span>
              </td>
              <Nums a={d[1]} b={d[2]} />
              <td>
                {labels.task.length > 1 && (
                  <button
                    type="button"
                    className="tdel"
                    data-del={i}
                    aria-label={`Delete ${d[0]}`}
                    title="Delete"
                    onClick={() => {
                      dispatch({ type: 'review/deleteSegment', seg: i });
                      onReset();
                    }}
                  >
                    ×
                  </button>
                )}
              </td>
            </tr>
          ))}
          <tr>
            <td colSpan={6}>
              <button
                type="button"
                className="add"
                id="addseg"
                onClick={() => {
                  dispatch({ type: 'review/addSegment' });
                  onReset();
                }}
              >
                + Subtask
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      {run.o === 'f' && (
        <div className="fsec">
          <h4>
            <i className="sw fl" />
            Failure
            {review?.fail?.state === 'proposed' && <span className="tag ptag">proposed</span>}
          </h4>
          <table className="et">
            <thead>
              <tr>
                <th>Time</th>
                <th>Subtask</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{labels.fail != null ? fs(labels.fail) : '?'}</td>
                <td>{failSubtask(labels) || '?'}</td>
                <td>
                  <Dropdown
                    {...menu('r')}
                    val={labels.ftype}
                    opts={reasons}
                    add="Add reason"
                    empty="Pick a reason"
                    onPick={(reason) => {
                      dispatch({ type: 'review/pickReason', reason });
                      onReset('r');
                    }}
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
