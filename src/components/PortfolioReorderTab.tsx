/**
 * PortfolioReorderTab.tsx
 *
 * Drag-and-drop reordering panel for portfolio items.
 * Splits items into Photos and Videos tabs, then into per-category sections.
 * Saving writes sortOrder values back to Firestore in a single batch write.
 * Each card also has a delete button that removes the item from Firestore.
 */

import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    rectSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
    GripVertical, Loader2, CheckCircle, ChevronDown, ChevronUp,
    Video, Image as ImageIcon, Trash2, ArrowLeft, Plus,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { portfolioService, storageService } from '@/lib/firebaseService';
import { useStore } from '@/hooks/useStore';
import type { PortfolioItem } from '@/types';

// ─── Confirm Dialog ────────────────────────────────────────────────────────────
function ConfirmDialog({
    open,
    title,
    message,
    onConfirm,
    onCancel,
}: {
    open: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    if (!open) return null;
    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
            <div className="bg-card border border-border rounded-xl shadow-2xl p-6 max-w-sm w-full mx-4">
                <h3 className="text-base font-bold mb-2">{title}</h3>
                <p className="text-sm text-muted-foreground mb-6">{message}</p>
                <div className="flex gap-3 justify-end">
                    <Button variant="outline" size="sm" onClick={onCancel}>
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        className="bg-red-600 hover:bg-red-700 text-white"
                        onClick={onConfirm}
                    >
                        Delete
                    </Button>
                </div>
            </div>
        </div>
    );
}

// ─── Video Thumbnail ───────────────────────────────────────────────────────────
// Uses the native poster attribute so the thumbnail shows immediately.
// Falls back to the first video frame (preload="auto", no crossOrigin) for
// items that have no stored thumbnail. Hover plays the clip inline.
function VideoThumb({ videoUrl, poster, className }: { videoUrl: string; poster?: string; className?: string }) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const [playing, setPlaying] = useState(false);

    const onMouseEnter = () => {
        if (videoRef.current) {
            videoRef.current.currentTime = 0;
            videoRef.current.play().catch(() => {});
        }
        setPlaying(true);
    };

    const onMouseLeave = () => {
        if (videoRef.current) {
            videoRef.current.pause();
            videoRef.current.currentTime = 0;
        }
        setPlaying(false);
    };

    return (
        <div
            className={`relative w-full h-full overflow-hidden ${className ?? ''}`}
            style={{ background: '#111' }}
            onMouseEnter={onMouseEnter}
            onMouseLeave={onMouseLeave}
        >
            {/*
              poster= shows the thumbnail image instantly.
              preload="auto" (no crossOrigin) loads the first video frame as
              the fallback for items that have no stored thumbnail URL.
            */}
            <video
                ref={videoRef}
                src={videoUrl}
                poster={poster || undefined}
                preload="auto"
                muted
                playsInline
                loop
                className="absolute inset-0 w-full h-full object-cover"
            />

            {/* Play icon overlay — hidden while playing */}
            {!playing && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    <div className="w-8 h-8 rounded-full bg-black/50 flex items-center justify-center">
                        <svg className="w-4 h-4 text-white ml-0.5" fill="currentColor" viewBox="0 0 16 16">
                            <path d="M3 2.5v11l10-5.5L3 2.5z" />
                        </svg>
                    </div>
                </div>
            )}
        </div>
    );
}

// ─── Thumbnail URL helper ───────────────────────────────────────────────────────
// Returns a small preview version of the URL where the CDN supports it.
// Falls back to the original for Firebase Storage / unknown CDNs.
function previewSrc(url: string): string {
    if (!url) return url;
    // Unsplash
    if (url.includes('images.unsplash.com')) {
        const base = url.split('?')[0];
        return `${base}?w=300&q=55&auto=format&fit=crop`;
    }
    // Cloudinary (insert f_auto,w_300,q_60 after /upload/)
    if (url.includes('res.cloudinary.com')) {
        return url.replace('/upload/', '/upload/f_auto,w_300,q_60/');
    }
    // imgix
    if (url.includes('.imgix.net')) {
        const sep = url.includes('?') ? '&' : '?';
        return `${url}${sep}w=300&q=60&auto=format`;
    }
    // Everything else (Firebase Storage, etc.) — use as-is
    return url;
}

// ─── Sortable Card ─────────────────────────────────────────────────────────────
function SortableCard({
    item,
    onDelete,
}: {
    item: PortfolioItem;
    onDelete: (item: PortfolioItem) => void;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
    const [imgFailed, setImgFailed] = useState(false);

    const style: React.CSSProperties = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 50 : undefined,
    };

    const thumb = item.thumbnail || item.image;

    return (
        <div
            ref={setNodeRef}
            style={style}
            className="relative group rounded-lg overflow-hidden border border-border bg-card shadow-sm select-none"
        >
            {/* Drag handle */}
            <div
                {...attributes}
                {...listeners}
                className="absolute top-2 left-2 z-10 p-1 rounded bg-black/50 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity cursor-grab active:cursor-grabbing touch-none"
            >
                <GripVertical className="w-4 h-4 text-white" />
            </div>

            {/* Delete button */}
            <button
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    onDelete(item);
                }}
                className="absolute top-2 right-2 z-10 p-1 rounded bg-red-600/80 hover:bg-red-600 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                title="Delete item"
            >
                <Trash2 className="w-3.5 h-3.5 text-white" />
            </button>

            {/* Thumbnail — video items show poster image + hover-to-play */}
            <div className="aspect-video overflow-hidden">
                {item.videoUrl ? (
                    <VideoThumb videoUrl={item.videoUrl} poster={thumb || undefined} className="w-full h-full" />
                ) : thumb && !imgFailed ? (
                    <img
                        src={previewSrc(thumb)}
                        alt={item.title || item.category}
                        className="w-full h-full object-cover"
                        loading="lazy"
                        decoding="async"
                        onError={() => setImgFailed(true)}
                    />
                ) : (
                    <div className="w-full h-full bg-muted flex items-center justify-center text-muted-foreground text-xs">
                        No image
                    </div>
                )}
            </div>

            {/* Info */}
            <div className="p-2">
                <p className="text-xs font-medium truncate">{item.title || '(untitled)'}</p>
                {item.client && <p className="text-[10px] text-muted-foreground truncate">{item.client}</p>}
            </div>

            {/* Video badge */}
            {item.videoUrl && (
                <Badge className="absolute bottom-8 right-2 text-[9px] py-0 px-1" variant="secondary">
                    <Video className="w-2.5 h-2.5 mr-0.5" />Video
                </Badge>
            )}
        </div>
    );
}

// ─── Category Section ──────────────────────────────────────────────────────────
function CategorySection({
    label,
    items,
    onReorder,
    onDelete,
}: {
    label: string;
    items: PortfolioItem[];
    onReorder: (newItems: PortfolioItem[]) => void;
    onDelete: (item: PortfolioItem) => void;
}) {
    const [collapsed, setCollapsed] = useState(false);
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );

    const handleDragEnd = useCallback(
        (event: DragEndEvent) => {
            const { active, over } = event;
            if (over && active.id !== over.id) {
                const oldIndex = items.findIndex(i => i.id === active.id);
                const newIndex = items.findIndex(i => i.id === over.id);
                onReorder(arrayMove(items, oldIndex, newIndex));
            }
        },
        [items, onReorder],
    );

    return (
        <div className="mb-8">
            {/* Section header */}
            <button
                onClick={() => setCollapsed(c => !c)}
                className="flex items-center gap-2 w-full text-left mb-3 group"
            >
                <span className="text-sm font-semibold text-[#8f5e25] uppercase tracking-wide">
                    {label}
                </span>
                <Badge variant="outline" className="text-xs">{items.length}</Badge>
                <span className="ml-auto text-muted-foreground group-hover:text-foreground transition-colors">
                    {collapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
                </span>
            </button>

            {!collapsed && (
                <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                    <SortableContext items={items.map(i => i.id)} strategy={rectSortingStrategy}>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                            {items.map(item => (
                                <SortableCard key={item.id} item={item} onDelete={onDelete} />
                            ))}
                        </div>
                    </SortableContext>
                </DndContext>
            )}

            {items.length === 0 && !collapsed && (
                <p className="text-sm text-muted-foreground italic py-4">No items in this category.</p>
            )}
        </div>
    );
}

// ─── Main Component ────────────────────────────────────────────────────────────
export function PortfolioReorderTab({
    items,
    categories,
}: {
    items: PortfolioItem[];
    categories: string[];
}) {
    const [localItems, setLocalItems] = useState<PortfolioItem[]>([]);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [activeType, setActiveType] = useState<'photo' | 'video'>('photo');
    const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingItemsRef = useRef<PortfolioItem[]>([]);

    // Confirm-delete dialog state
    const [pendingDelete, setPendingDelete] = useState<PortfolioItem | null>(null);
    const [deleting, setDeleting] = useState(false);

    // Sync from props whenever items change
    useEffect(() => {
        setLocalItems([...items].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)));
    }, [items]);

    const formatLabel = (slug: string) =>
        slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

    const photoCategories = categories.filter(cat =>
        localItems.some(i => i.category === cat && !i.videoUrl),
    );
    const videoCategories = categories.filter(cat =>
        localItems.some(i => i.category === cat && !!i.videoUrl),
    );
    const activeCategories = activeType === 'photo' ? photoCategories : videoCategories;

    const doSave = useCallback(async () => {
        const items = pendingItemsRef.current;
        setSaving(true);
        try {
            const byCategory: Record<string, PortfolioItem[]> = {};
            for (const item of items) {
                if (!byCategory[item.category]) byCategory[item.category] = [];
                byCategory[item.category].push(item);
            }
            const updates: { id: string; sortOrder: number }[] = [];
            for (const catItems of Object.values(byCategory)) {
                catItems.forEach((item, idx) => updates.push({ id: item.id, sortOrder: idx }));
            }
            await portfolioService.batchUpdateSortOrder(updates);
            setSaved(true);
            setTimeout(() => setSaved(false), 3000);
        } catch (err) {
            console.error(err);
        } finally {
            setSaving(false);
        }
    }, []);

    const handleReorder = useCallback(
        (category: string, newItems: PortfolioItem[]) => {
            setSaved(false);
            setLocalItems(prev => {
                // Replace only the items that were dragged; the same category's other type (videos/photos) stays.
                const moved = new Set(newItems.map(i => i.id));
                const others = prev.filter(i => i.category !== category || !moved.has(i.id));
                const next = [...others, ...newItems];
                pendingItemsRef.current = next;
                if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
                saveTimerRef.current = setTimeout(doSave, 800);
                return next;
            });
        },
        [doSave],
    );

    // Called when user clicks the trash icon on a card
    const handleDeleteRequest = useCallback((item: PortfolioItem) => {
        setPendingDelete(item);
    }, []);

    // Confirmed — delete from Firestore and remove from local state
    const handleDeleteConfirm = async () => {
        if (!pendingDelete) return;
        setDeleting(true);
        try {
            await portfolioService.delete(pendingDelete.id);
            setLocalItems(prev => prev.filter(i => i.id !== pendingDelete.id));
            setPendingDelete(null);
        } catch (err) {
            console.error(err);
            alert('Failed to delete item. Please try again.');
        } finally {
            setDeleting(false);
        }
    };

    return (
        <>
            {/* Confirm Delete Dialog */}
            <ConfirmDialog
                open={!!pendingDelete}
                title="Delete Portfolio Item"
                message={
                    pendingDelete
                        ? `Are you sure you want to permanently delete "${pendingDelete.title || '(untitled)'}"? This cannot be undone.`
                        : ''
                }
                onConfirm={handleDeleteConfirm}
                onCancel={() => !deleting && setPendingDelete(null)}
            />

            <div className="space-y-6">
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                        <h2 className="text-xl font-bold">Reorder Portfolio</h2>
                        <p className="text-sm text-muted-foreground mt-1">
                            Drag and drop to rearrange. Order saves automatically after each move.
                        </p>
                    </div>
                    <div className="flex items-center gap-2 text-sm shrink-0 h-9 px-2">
                        {saving ? (
                            <span className="flex items-center gap-1.5 text-muted-foreground">
                                <Loader2 className="w-4 h-4 animate-spin" />Saving…
                            </span>
                        ) : saved ? (
                            <span className="flex items-center gap-1.5 text-green-400">
                                <CheckCircle className="w-4 h-4" />Saved
                            </span>
                        ) : (
                            <span className="text-muted-foreground/50 text-xs">Auto-saves on drag</span>
                        )}
                    </div>
                </div>

                {/* Photo / Video type switcher */}
                <div className="flex gap-2">
                    <button
                        onClick={() => setActiveType('photo')}
                        className={`flex items-center gap-2 px-5 py-2 rounded-xl font-semibold text-sm transition-all ${
                            activeType === 'photo'
                                ? 'bg-gradient-to-r from-[#8f5e25] to-[#cbb26a] text-white shadow-md'
                                : 'bg-[#cbb26a]/10 text-[#8f5e25] hover:bg-[#cbb26a]/20'
                        }`}
                    >
                        <ImageIcon className="w-4 h-4" />Photos
                    </button>
                    <button
                        onClick={() => setActiveType('video')}
                        className={`flex items-center gap-2 px-5 py-2 rounded-xl font-semibold text-sm transition-all ${
                            activeType === 'video'
                                ? 'bg-gradient-to-r from-[#8f5e25] to-[#cbb26a] text-white shadow-md'
                                : 'bg-[#cbb26a]/10 text-[#8f5e25] hover:bg-[#cbb26a]/20'
                        }`}
                    >
                        <Video className="w-4 h-4" />Videos
                    </button>
                </div>

                {/* Category sections */}
                {activeCategories.length === 0 ? (
                    <p className="text-muted-foreground text-sm py-8 text-center">
                        No {activeType} items found.
                    </p>
                ) : (
                    activeCategories.map(cat => {
                        const catItems = localItems.filter(
                            i => i.category === cat && (activeType === 'video' ? !!i.videoUrl : !i.videoUrl),
                        );
                        return (
                            <CategorySection
                                key={cat}
                                label={formatLabel(cat)}
                                items={catItems}
                                onReorder={newItems => handleReorder(cat, newItems)}
                                onDelete={handleDeleteRequest}
                            />
                        );
                    })
                )}
            </div>
        </>
    );
}

// ─── Single-category manager (Admin → Portfolio → click a category) ───────────
// Reorder, add and delete the photos (and videos) of one category.
// The order shown here is the order on the public site (sortOrder within category).
const nextSortOrder = (list: PortfolioItem[]) =>
    list.reduce((max, i) => Math.max(max, i.sortOrder ?? 0), -1) + 1;

export function PortfolioCategoryManager({
    category,
    type,
    items,
    onBack,
    onCreate,
    onDelete,
    onAddVideo,
}: {
    category: string;
    type: 'photo' | 'video';
    items: PortfolioItem[];
    onBack: () => void;
    onCreate: (item: Omit<PortfolioItem, 'id'>) => Promise<void>;
    onDelete: (id: string) => Promise<void>;
    onAddVideo: (sortOrder: number) => void;
}) {
    const [uploadMsg, setUploadMsg] = useState('');
    const [saving, setSaving] = useState(false);
    const [pendingDelete, setPendingDelete] = useState<PortfolioItem | null>(null);
    const fileRef = useRef<HTMLInputElement>(null);

    const catItems = items
        .filter(i => i.category === category)
        .sort((a, b) => (a.sortOrder ?? 999999) - (b.sortOrder ?? 999999));
    const photos = catItems.filter(i => !i.videoUrl);
    const videos = catItems.filter(i => !!i.videoUrl);
    const label = category.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

    // Update the shared store first so every admin view shows the new order, then persist.
    const handleReorder = async (ordered: PortfolioItem[]) => {
        const order = new Map(ordered.map((item, idx) => [item.id, idx]));
        useStore.setState(s => ({
            portfolioItems: s.portfolioItems.map(p => (order.has(p.id) ? { ...p, sortOrder: order.get(p.id) } : p)),
        }));
        setSaving(true);
        try {
            await portfolioService.batchUpdateSortOrder(ordered.map((item, idx) => ({ id: item.id, sortOrder: idx })));
        } catch (err) {
            console.error(err);
            alert('Could not save the new order. Please refresh the page and try again.');
        } finally {
            setSaving(false);
        }
    };

    const handleAddPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = ''; // allow picking the same file again
        if (!files.length) return;
        let sortOrder = nextSortOrder(photos); // new photos go to the end
        const failed: string[] = [];
        for (const [i, file] of files.entries()) {
            setUploadMsg(`Uploading ${i + 1} of ${files.length}…`);
            try {
                const url = await storageService.uploadFile(file, 'portfolio/images');
                await onCreate({
                    title: '', category, type: 'photo', image: url, videoUrl: '', thumbnail: '',
                    description: '', client: '', featured: false, sortOrder: sortOrder++, date: new Date(),
                });
            } catch (err) {
                console.error(err);
                failed.push(file.name);
            }
        }
        setUploadMsg('');
        if (failed.length) alert(`These photos did not upload: ${failed.join(', ')}`);
    };

    const handleDeleteConfirm = async () => {
        if (!pendingDelete) return;
        const id = pendingDelete.id;
        setPendingDelete(null);
        await onDelete(id);
    };

    return (
        <>
            <ConfirmDialog
                open={!!pendingDelete}
                title="Delete from portfolio"
                message={`Remove this ${pendingDelete?.videoUrl ? 'video' : 'photo'} from ${label}? It will be gone from your website. This cannot be undone.`}
                onConfirm={handleDeleteConfirm}
                onCancel={() => setPendingDelete(null)}
            />

            <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <Button variant="ghost" size="sm" onClick={onBack}>
                            <ArrowLeft className="w-4 h-4 mr-1" />All categories
                        </Button>
                        <h2 className="text-xl font-bold">{label}</h2>
                        {saving && <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {uploadMsg && (
                            <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                                <Loader2 className="w-4 h-4 animate-spin" />{uploadMsg}
                            </span>
                        )}
                        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={handleAddPhotos} />
                        {type === 'photo' ? (
                            <Button onClick={() => fileRef.current?.click()} disabled={!!uploadMsg} className="btn-gold text-white">
                                <Plus className="w-4 h-4 mr-1" />Add Photos
                            </Button>
                        ) : (
                            <Button onClick={() => onAddVideo(nextSortOrder(videos))} className="btn-gold text-white">
                                <Plus className="w-4 h-4 mr-1" />Add Video
                            </Button>
                        )}
                    </div>
                </div>
                <p className="text-sm text-muted-foreground">
                    Drag a {type} by its handle (top left) to move it. This order is the order on the {type === 'photo' ? 'Photos' : 'Videos'} side of your website. New {type}s go to the end.
                </p>
                {type === 'photo'
                    ? <CategorySection label="Photos" items={photos} onReorder={handleReorder} onDelete={setPendingDelete} />
                    : <CategorySection label="Videos" items={videos} onReorder={handleReorder} onDelete={setPendingDelete} />}
            </div>
        </>
    );
}
