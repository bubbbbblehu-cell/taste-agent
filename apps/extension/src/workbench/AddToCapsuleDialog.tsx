import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { AssetItem } from '@taste-agent/core';
import { db } from '../storage/db';
import { addAssetsToCapsule, createCapsule } from './capsuleActions';
import { Button, Modal, inputClass } from './ui';

const NEW = '__new__';

export function AddToCapsuleDialog({ assets, onClose }: { assets: AssetItem[]; onClose: (done: boolean) => void }) {
  const capsules = useLiveQuery(() => db.capsules.orderBy('updatedAt').reverse().toArray(), [], []);
  const [choice, setChoice] = useState<string>('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const selected = choice || (capsules.length ? capsules[0].id : NEW);
  const hasVideo = assets.some((a) => a.mediaType === 'video');
  const hasWeb = assets.some((a) => a.mediaType === 'website');

  const confirm = async () => {
    setSaving(true);
    const ids = assets.map((a) => a.id);
    if (selected === NEW) {
      await createCapsule({
        name,
        description: '',
        primaryMedia: hasVideo && hasWeb ? 'mixed' : hasVideo ? 'video' : 'website',
        assetIds: ids,
      });
    } else {
      await addAssetsToCapsule(selected, ids);
    }
    onClose(true);
  };

  const option = (id: string, label: string, hint?: string) => (
    <label key={id} className="flex cursor-pointer items-center gap-3 rounded-[3px] px-3 py-2 text-[13px] hover:bg-sunken">
      <input
        type="radio"
        name="capsule"
        className="accent-[var(--color-ink)]"
        checked={selected === id}
        onChange={() => setChoice(id)}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint && <span className="shrink-0 font-mono text-[11px] text-faint">{hint}</span>}
    </label>
  );

  return (
    <Modal
      eyebrow="审美胶囊"
      title={`把 ${assets.length} 条素材加入胶囊`}
      width={480}
      onClose={() => onClose(false)}
      footer={
        <>
          <span />
          <div className="flex gap-1">
            <Button variant="ghost" onClick={() => onClose(false)}>取消</Button>
            <Button variant="primary" disabled={saving || (selected === NEW && !name.trim())} onClick={confirm}>
              加入
            </Button>
          </div>
        </>
      }
    >
      <div className="-mx-3">
        {capsules.map((c) => option(c.id, c.name, `${c.assetIds.length} 条`))}
        {option(NEW, '新建胶囊')}
      </div>
      {selected === NEW && (
        <input
          autoFocus
          className={`${inputClass} mt-3`}
          placeholder="胶囊名称，例如：暗色极简产品官网"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      )}
    </Modal>
  );
}
