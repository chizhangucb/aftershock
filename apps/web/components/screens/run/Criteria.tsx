'use client';

import { useRef } from 'react';
import { flushSync } from 'react-dom';
import type { CritGroup } from '@/lib/domain';
import { useAppState, useDispatch } from '@/lib/store';
import { Editable } from './Editable';

function Group({ group, title, hidden, id }: { group: CritGroup; title: string; hidden?: boolean; id?: string }) {
  const rows = useAppState((s) => s.crit[group]);
  const dispatch = useDispatch();
  const list = useRef<HTMLUListElement>(null);

  const add = () => {
    flushSync(() => dispatch({ type: 'crit/add', group }));
    const sentence = list.current?.lastElementChild?.querySelector('span');
    if (!sentence) return;
    sentence.focus();
    getSelection()?.selectAllChildren(sentence);
  };

  return (
    <div className="cgrp" id={id} hidden={hidden}>
      <h4>{title}</h4>
      <ul id={group} ref={list}>
        {rows.map(([name, sentence], row) => (
          <li key={row}>
            <Editable as="b" spellCheck={false} data-k={group} data-i={row} data-f="0" text={name} onText={(text) => dispatch({ type: 'crit/edit', group, row, field: 0, text })} />
            <Editable as="span" data-k={group} data-i={row} data-f="1" text={sentence} onText={(text) => dispatch({ type: 'crit/edit', group, row, field: 1, text })} />
          </li>
        ))}
      </ul>
      <button className="add" type="button" data-add={group} onClick={add}>
        + Add
      </button>
    </div>
  );
}

export function Criteria({ watch }: { watch: boolean }) {
  return (
    <details className="crit">
      <summary id="critsum">{watch ? 'Success criteria' : 'Intervene criteria'}</summary>
      <Group group="cstep" title="Step in when" id="cstepgrp" hidden={watch} />
      <Group group="cok" title="Success when" />
    </details>
  );
}
