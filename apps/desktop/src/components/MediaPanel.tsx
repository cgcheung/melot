import { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  ImagePlus,
  Images,
  X,
} from 'lucide-react';
import { localAssetUrl, pickCoverImage, pickImages, pickVideo } from '../lib/tauri';
import { useAppStore } from '../stores/appStore';

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** 本机图片缩略图：asset 协议预览，加载失败 / 非 Tauri 环境优雅占位。 */
function Thumb({ path, alt }: { path: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const url = localAssetUrl(path);
  if (!url || failed) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-neutral-100 text-neutral-400">
        <Images size={20} />
        <span className="max-w-full truncate px-1 text-[10px]">{fileName(path)}</span>
      </div>
    );
  }
  return (
    <img
      src={url}
      alt={alt}
      onError={() => setFailed(true)}
      className="h-full w-full object-cover"
      draggable={false}
    />
  );
}

export default function MediaPanel() {
  const editor = useAppStore((state) => state.editor);
  const setContentType = useAppStore((state) => state.setContentType);
  const addImages = useAppStore((state) => state.addImages);
  const setVideo = useAppStore((state) => state.setVideo);
  const removeMedia = useAppStore((state) => state.removeMedia);
  const moveMedia = useAppStore((state) => state.moveMedia);
  const nudgeMedia = useAppStore((state) => state.nudgeMedia);
  const setCover = useAppStore((state) => state.setCover);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  if (!editor) return null;
  const isImageText = editor.contentType === 'image_text';

  const importImages = async () => {
    const paths = await pickImages();
    if (paths.length > 0) addImages(paths);
  };
  const importVideo = async () => {
    const path = await pickVideo();
    if (path) setVideo(path);
  };
  const chooseCover = async () => {
    const path = await pickCoverImage();
    if (path) setCover(path);
  };

  return (
    <section className="px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-[12px] font-semibold tracking-wide text-neutral-500">素材</h3>
        <div className="flex rounded-lg bg-neutral-100 p-0.5">
          <button
            onClick={() => setContentType('image_text')}
            className={`flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium transition ${
              isImageText
                ? 'bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-neutral-500 hover:text-neutral-700'
            }`}
          >
            <Images size={14} /> 图文
          </button>
          <button
            onClick={() => setContentType('video')}
            className={`flex items-center gap-1 rounded-md px-3 py-1 text-xs font-medium transition ${
              !isImageText
                ? 'bg-white text-neutral-900 shadow-[0_1px_2px_rgba(0,0,0,0.06)]'
                : 'text-neutral-500 hover:text-neutral-700'
            }`}
          >
            <Film size={14} /> 视频
          </button>
        </div>
      </div>

      {isImageText ? (
        <div className="mt-3">
          <button
            onClick={() => void importImages()}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
          >
            <ImagePlus size={15} /> 添加图片
          </button>
          {editor.mediaFiles.length === 0 ? (
            <p className="mt-3 rounded-lg border border-dashed border-neutral-300 p-4 text-center text-xs text-neutral-400">
              支持 png / jpg / webp，拖拽可调整顺序
            </p>
          ) : (
            <div className="mt-3 grid grid-cols-5 gap-2.5">
              {editor.mediaFiles.map((path, index) => (
                <div
                  key={`${path}-${index}`}
                  draggable
                  onDragStart={() => setDragIndex(index)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => {
                    if (dragIndex !== null && dragIndex !== index) moveMedia(dragIndex, index);
                    setDragIndex(null);
                  }}
                  onDragEnd={() => setDragIndex(null)}
                  className={`group relative aspect-square cursor-grab overflow-hidden rounded-lg ring-1 ring-inset active:cursor-grabbing ${
                    dragIndex === index ? 'opacity-60 ring-neutral-400' : 'ring-black/5'
                  }`}
                  title={`第 ${index + 1} 张：${fileName(path)}（拖拽排序）`}
                >
                  <Thumb path={path} alt={`第 ${index + 1} 张图片`} />
                  <span className="absolute left-1 top-1 rounded bg-black/45 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white backdrop-blur-[2px]">
                    {index + 1}
                  </span>
                  <div className="absolute inset-x-0 bottom-0 flex justify-center gap-0.5 bg-black/45 py-1 opacity-0 backdrop-blur-[2px] transition group-hover:opacity-100">
                    <button
                      onClick={() => nudgeMedia(index, -1)}
                      disabled={index === 0}
                      className="rounded p-0.5 text-white hover:bg-white/20 disabled:opacity-30"
                      title="左移"
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <button
                      onClick={() => nudgeMedia(index, 1)}
                      disabled={index === editor.mediaFiles.length - 1}
                      className="rounded p-0.5 text-white hover:bg-white/20 disabled:opacity-30"
                      title="右移"
                    >
                      <ChevronRight size={14} />
                    </button>
                    <button
                      onClick={() => removeMedia(index)}
                      className="rounded p-0.5 text-white hover:bg-white/20"
                      title="删除"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3">
          <button
            onClick={() => void importVideo()}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
          >
            <Film size={15} /> 选择视频
          </button>
          {editor.mediaFiles.length === 0 || editor.mediaFiles[0] === undefined ? (
            <p className="mt-3 rounded-lg border border-dashed border-neutral-300 p-4 text-center text-xs text-neutral-400">
              支持 mp4 / mov / mkv / webm
            </p>
          ) : (
            <div className="mt-3 flex items-center justify-between rounded-lg border border-neutral-200/80 bg-[#FAFAF9] px-3 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-neutral-700">
                  {fileName(editor.mediaFiles[0])}
                </p>
                <p className="truncate text-[11px] text-neutral-400">{editor.mediaFiles[0]}</p>
              </div>
              <button
                onClick={() => removeMedia(0)}
                className="ml-3 rounded p-1 text-neutral-400 hover:bg-[#B42318]/[0.06] hover:text-[#9F2F2D]"
                title="移除视频"
              >
                <X size={15} />
              </button>
            </div>
          )}
        </div>
      )}

      <div className="mt-4 flex items-center gap-3 border-t border-neutral-100 pt-3">
        <span className="text-[12px] font-medium text-neutral-500">封面</span>
        {editor.coverPath ? (
          <div className="flex items-center gap-2">
            <div className="h-12 w-12 overflow-hidden rounded-md ring-1 ring-inset ring-black/5">
              <Thumb path={editor.coverPath} alt="封面预览" />
            </div>
            <button
              onClick={() => setCover(null)}
              className="rounded p-1 text-neutral-400 hover:bg-[#B42318]/[0.06] hover:text-[#9F2F2D]"
              title="移除封面"
            >
              <X size={14} />
            </button>
          </div>
        ) : (
          <button
            onClick={() => void chooseCover()}
            className="rounded-lg border border-neutral-200 bg-white px-3 py-1.5 text-xs text-neutral-600 transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-900"
          >
            选择封面
          </button>
        )}
      </div>
    </section>
  );
}