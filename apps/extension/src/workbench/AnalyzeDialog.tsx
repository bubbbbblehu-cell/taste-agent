import { useEffect, useState } from 'react';
import { estimateAnalysisUsage, PROVIDER_META, type AssetItem, type ProviderConfig } from '@taste-agent/core';
import { getModelSettings } from '../storage/db';
import { analyzeAssets } from './assetActions';
import { Button, Modal, formatUsage } from './ui';

export function AnalyzeDialog({
  assets,
  onClose,
  onOpenSettings,
}: {
  assets: AssetItem[];
  onClose: () => void;
  onOpenSettings: () => void;
}) {
  const [config, setConfig] = useState<ProviderConfig | null>(null);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    void getModelSettings().then((s) => setConfig(s.parse));
  }, []);

  if (!config) return null;
  const ready = !!config.apiKey.trim() && !!config.model.trim();
  const estimate = estimateAnalysisUsage(config.provider, assets);
  const reanalyze = assets.filter((a) => a.status === 'ready' || a.status === 'noise').length;
  const videos = assets.filter((a) => a.mediaType === 'video').length;

  const start = async () => {
    setStarting(true);
    await analyzeAssets(assets);
    onClose();
  };

  return (
    <Modal
      eyebrow="解析"
      title={`解析 ${assets.length} 条素材`}
      width={520}
      onClose={onClose}
      footer={
        <>
          <p className="text-xs leading-5 text-muted">在后台运行，关掉工作台也会继续。</p>
          <div className="flex shrink-0 gap-1">
            <Button variant="ghost" onClick={onClose}>取消</Button>
            {ready ? (
              <Button variant="primary" disabled={starting || assets.length === 0} onClick={start}>
                开始解析
              </Button>
            ) : (
              <Button variant="primary" onClick={onOpenSettings}>去设置</Button>
            )}
          </div>
        </>
      }
    >
      {ready ? (
        <dl className="space-y-3 text-[13px]">
          <div className="grid grid-cols-[96px_1fr] gap-4">
            <dt className="text-muted">解析模型</dt>
            <dd className="font-mono text-xs leading-5">
              {PROVIDER_META[config.provider].label} · {config.model}
            </dd>
          </div>
          <div className="grid grid-cols-[96px_1fr] gap-4">
            <dt className="text-muted">预估用量</dt>
            <dd className="leading-5">
              约 {formatUsage(estimate, config)}
              {config.inputPricePerMTok === undefined && (
                <span className="block text-xs text-faint">在设置页填写单价后可显示预估费用。</span>
              )}
            </dd>
          </div>
          <div className="grid grid-cols-[96px_1fr] gap-4">
            <dt className="text-muted">说明</dt>
            <dd className="space-y-1 leading-6 text-muted">
              <p>每条最多发送 3 张短边 768px 的截图，以及抽到的真实 CSS 和你的批注。</p>
              <p>解析结束后，工作台会用文本摘要生成胶囊建议，确认后才归档。</p>
              {reanalyze > 0 && <p>其中 {reanalyze} 条已经解析过，会重新调用模型并覆盖原结果。</p>}
              {videos > 0 && <p>其中 {videos} 条视频将发送 1 张 6 帧关键帧 Storyboard 拼图（不上传原视频）。</p>}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-[13px] leading-6 text-muted">
          还没有配置解析模型。请先在设置页填写服务商、API Key 和模型名，并测试连接。
        </p>
      )}
    </Modal>
  );
}
