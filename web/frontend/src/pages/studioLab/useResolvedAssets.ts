import { useEffect, useMemo, useState } from 'react';
import { mediaUrl } from '../../lib/api';
import type { LabAssetRef } from '../../lib/studioLab';
import { getLabFile } from '../../lib/studioLabFiles';
import type { LabStoredFile } from '../../lib/studioLabFiles';

export function assetUrlOf(asset: LabAssetRef): string | null {
  if (asset.kind === 'sample') return asset.url;
  if (asset.kind === 'library') return mediaUrl(asset.path);
  return null;
}

export function useResolvedUrl(asset: LabAssetRef | null | undefined): { url: string | null; missing: boolean } {
  const direct = asset ? assetUrlOf(asset) : null;
  const [state, setState] = useState<{ url: string | null; missing: boolean }>({ url: direct, missing: false });
  useEffect(() => {
    if (!asset) {
      setState({ url: null, missing: false });
      return;
    }
    if (asset.kind !== 'upload') {
      setState({ url: direct, missing: false });
      return;
    }
    let revoked: string | null = null;
    let active = true;
    setState({ url: null, missing: false });
    getLabFile(asset.fileId)
      .then((stored: LabStoredFile | null) => {
        if (!active) return;
        if (!stored) {
          setState({ url: null, missing: true });
          return;
        }
        const url = URL.createObjectURL(stored.blob);
        revoked = url;
        setState({ url, missing: false });
      })
      .catch(() => {
        if (active) setState({ url: null, missing: true });
      });
    return () => {
      active = false;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [asset, direct]);
  return state;
}

export interface ResolvedAsset {
  asset: LabAssetRef;
  url: string | null;
  loading: boolean;
  missing: boolean;
}

/** 批量解析素材 URL（支持示例/媒体库直链及 IndexedDB 上传文件），严格保持原数量与顺序。 */
export function useResolvedAssets(assets: LabAssetRef[]): ResolvedAsset[] {
  const uploadIds = useMemo(
    () => Array.from(new Set(assets.filter((item) => item.kind === 'upload').map((item) => item.fileId))),
    [assets],
  );
  const uploadKey = uploadIds.join('|');
  const [resolvedUploads, setResolvedUploads] = useState<Record<string, { url: string | null; missing: boolean }>>({});

  useEffect(() => {
    if (!uploadIds.length) {
      setResolvedUploads({});
      return;
    }
    let active = true;
    const created: string[] = [];
    setResolvedUploads({});
    void Promise.all(uploadIds.map(async (fileId) => {
      try {
        const stored = await getLabFile(fileId);
        if (!active) return [fileId, { url: null, missing: false }] as const;
        if (!stored) return [fileId, { url: null, missing: true }] as const;
        const url = URL.createObjectURL(stored.blob);
        created.push(url);
        return [fileId, { url, missing: false }] as const;
      } catch {
        return [fileId, { url: null, missing: true }] as const;
      }
    })).then((entries) => {
      if (!active) return;
      setResolvedUploads(Object.fromEntries(entries));
    });
    return () => {
      active = false;
      for (const url of created) URL.revokeObjectURL(url);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadKey]);

  return useMemo(() => assets.map((asset) => {
    if (asset.kind !== 'upload') {
      const url = assetUrlOf(asset);
      return { asset, url, loading: false, missing: !url };
    }
    const entry = resolvedUploads[asset.fileId];
    if (!entry) return { asset, url: null, loading: true, missing: false };
    return { asset, url: entry.url, loading: false, missing: entry.missing };
  }), [assets, resolvedUploads]);
}
