'use client';

import { useEffect, useRef } from 'react';
import { recordDemoText, type Task } from '@/lib/domain';
import { useAppState, useDispatch, useMode } from '@/lib/store';
import { Editable } from './Editable';

function Demo({ task, index }: { task: Task; index: number }) {
  const mode = useMode();
  const rec = useAppState((s) => s.station.rec).find((r) => r.task === index);
  const dispatch = useDispatch();
  if (task.demo)
    return (
      <div className="demo">
        <video
          src={`${task.demo}.mp4`}
          poster={`${task.demo}.jpg`}
          muted
          loop
          playsInline
          preload="none"
          onClick={(e) => {
            const v = e.currentTarget;
            if (v.paused) v.play().catch(() => {});
            else v.pause();
          }}
        ></video>
        <span>Demo · leader arm · 15 s</span>
      </div>
    );
  if (mode === 'log')
    return (
      <div className="demo">
        <span className="muted wait">Record a demo with your software. It shows up here.</span>
      </div>
    );
  return (
    <div className="demo">
      <button type="button" className="add" data-rec={index} disabled={!!rec} onClick={() => dispatch({ type: 'station/recordDemoStart', task: index })}>
        {rec ? recordDemoText(rec.n) : 'Record a demo'}
      </button>
    </div>
  );
}

export function Tasks() {
  const tasks = useAppState((s) => s.tasks);
  const subSel = useAppState((s) => s.station.subSel);
  const dispatch = useDispatch();

  // Selector of a name that was just added; it takes focus with its text selected once it is on the page.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current) return;
    const el = document.querySelector<HTMLElement>(focusNext.current);
    focusNext.current = null;
    if (!el) return;
    el.focus();
    getSelection()?.selectAllChildren(el);
  });

  return (
    <div className="tasks">
      <h3>Tasks</h3>
      <ul id="tasks">
        {tasks.map((task, i) => {
          const open = subSel?.task === i ? task.subtasks[subSel.sub] : undefined;
          return (
            <li key={i}>
              <div className="trow">
                <Editable data-i={i} value={task.name} onEdit={(name) => dispatch({ type: 'task/rename', task: i, name })} />
                <button type="button" className={task.inUse ? 'use on' : 'use'} data-u={i} onClick={() => dispatch({ type: 'task/use', task: i })}>
                  {task.inUse ? 'in use' : 'Use'}
                </button>
              </div>
              <ol className="subs" aria-label="Subtasks">
                {task.subtasks.map((sub, j) => (
                  <li
                    key={j}
                    className={subSel?.task === i && subSel.sub === j ? 'on' : ''}
                    data-sc={`${i}.${j}`}
                    title={sub.desc}
                    onClick={() => dispatch({ type: 'subtask/select', task: i, sub: j })}
                  >
                    <i className={`sw t${j % 8}`}></i>
                    <Editable
                      spellCheck={false}
                      data-s={`${i}.${j}`}
                      value={sub.name}
                      onEdit={(name) => dispatch({ type: 'subtask/rename', task: i, sub: j, name })}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        e.preventDefault();
                        e.currentTarget.blur();
                      }}
                    />
                    <button
                      type="button"
                      className="sx"
                      data-sx={`${i}.${j}`}
                      aria-label={`Remove ${sub.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatch({ type: 'subtask/remove', task: i, sub: j });
                      }}
                    >
                      ×
                    </button>
                  </li>
                ))}
                <li className="plain" style={{ border: 0, padding: 0 }}>
                  <button
                    type="button"
                    className="sadd"
                    data-sa={i}
                    onClick={() => {
                      focusNext.current = `[data-s="${i}.${task.subtasks.length}"]`;
                      dispatch({ type: 'subtask/add', task: i });
                    }}
                  >
                    + Subtask
                  </button>
                </li>
              </ol>
              <div id={`sd${i}`}>
                {open && subSel && (
                  <p className="sdone">
                    <i className={`sw t${subSel.sub % 8}`}></i>
                    <b>{open.name}</b>
                    <Editable
                      spellCheck={false}
                      data-dw={`${i}.${subSel.sub}`}
                      value={open.desc}
                      onEdit={(desc) => dispatch({ type: 'subtask/describe', task: i, sub: subSel.sub, desc })}
                    />
                  </p>
                )}
              </div>
              <Demo task={task} index={i} />
            </li>
          );
        })}
      </ul>
      <button
        className="add"
        type="button"
        id="addtask"
        onClick={() => {
          focusNext.current = '#tasks > li:last-child [data-i]';
          dispatch({ type: 'task/add' });
        }}
      >
        + New task
      </button>
    </div>
  );
}
