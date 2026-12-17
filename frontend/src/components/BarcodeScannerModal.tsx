import React, { useState, useEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { BarcodeDetector as WasmBarcodeDetector, prepareZXingModule } from 'barcode-detector/ponyfill';
import { X, Camera, Check, AlertTriangle, BookOpen, RefreshCw, Search, Sparkles, Flashlight, ZoomIn, Image as ImageIcon, SwitchCamera } from 'lucide-react';
import { useLibraryStore } from '../store/useLibraryStore';
import { createBook } from '../api/client';
import type { BookCondition, ReadingStatus } from '../types/book';
import { GenrePicker } from './GenrePicker';
import { parseAndNormalizeGenres } from '../utils/genreNormalizer';

// Helper functions to convert between ISBN-13 and ISBN-10
function deriveIsbn10(isbn13: string): string | null {
  const clean = isbn13.replace(/[^0-9X]/gi, '').trim();
  if (!/^978\d{10}$/.test(clean)) return null;
  const core = clean.substring(3, 12);
  let s = 0;
  for (let i = 0; i < 9; i++) {
    s += parseInt(core[i], 10) * (10 - i);
  }
  const rem = (11 - (s % 11)) % 11;
  const cd = rem === 10 ? 'X' : rem.toString();
  return core + cd;
}

function deriveIsbn13(isbn10: string): string | null {
  const clean = isbn10.replace(/[^0-9X]/gi, '').trim();
  if (!/^\d{9}[\dX]$/i.test(clean)) return null;
  const core = '978' + clean.substring(0, 9);
  let s = 0;
  for (let i = 0; i < 12; i++) {
    s += parseInt(core[i], 10) * (i % 2 === 0 ? 1 : 3);
  }
  const cd = (10 - (s % 10)) % 10;
  return core + cd.toString();
}

function isValidIsbn13(code: string): boolean {
  if (!/^(978|979)\d{10}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += parseInt(code[i], 10) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === parseInt(code[12], 10);
}

function isValidIsbn10(code: string): boolean {
  if (!/^\d{9}[\dX]$/i.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += parseInt(code[i], 10) * (10 - i);
  }
  const last = code[9].toUpperCase() === 'X' ? 10 : parseInt(code[9], 10);
  sum += last;
  return sum % 11 === 0;
}

/** Extract and validate an ISBN-13 or ISBN-10 from raw scanner output (including EAN-13+5). */
function extractValidIsbn(raw: string): string | null {
  const clean = raw.replace(/[^0-9X]/gi, '').trim().toUpperCase();
  // Handle EAN-13 with 5-digit price add-on (18 digits) or 2-digit add-on (15 digits)
  if ((clean.length === 18 || clean.length === 15) && (clean.startsWith('978') || clean.startsWith('979'))) {
    const candidate = clean.slice(0, 13);
    if (isValidIsbn13(candidate)) return candidate;
  }
  if (clean.length === 13 && isValidIsbn13(clean)) return clean;
  if (clean.length === 10 && isValidIsbn10(clean)) return clean;
  return null;
}

export const BarcodeScannerModal: React.FC = () => {
  const {
    scannerOpen,
    setScannerOpen,
    books,
    alcoveOverview,
    loadBooks,
    authToken,
    addToast,
  } = useLibraryStore();

  const [scannedIsbn, setScannedIsbn] = useState<string>('');
  const [isbn10, setIsbn10] = useState<string>('');
  const [isbn13, setIsbn13] = useState<string>('');
  const [duplicateBook, setDuplicateBook] = useState<any>(null);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState<boolean>(false);
  const [torchOn, setTorchOn] = useState<boolean>(false);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number } | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [availableCameras, setAvailableCameras] = useState<MediaDeviceInfo[]>([]);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState<boolean>(false);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  
  // Review before save form fields
  const [title, setTitle] = useState('');
  const [authors, setAuthors] = useState('');
  const [genre, setGenre] = useState('');
  const [publisher, setPublisher] = useState('');
  const [pubYear, setPubYear] = useState<number | undefined>(undefined);
  const [pageCount, setPageCount] = useState<number | undefined>(undefined);
  const [description, setDescription] = useState<string>('');
  const [previewLink, setPreviewLink] = useState<string>('');
  const [communityRating, setCommunityRating] = useState<number | undefined>(undefined);
  const [communityRatingCount, setCommunityRatingCount] = useState<number | undefined>(undefined);
  const [heightMm, setHeightMm] = useState<number | undefined>(undefined);
  const [thicknessMm, setThicknessMm] = useState<number | undefined>(undefined);
  const [coverUrl, setCoverUrl] = useState('');
  const [purchasePrice, setPurchasePrice] = useState<number>(0);
  const [rp, setRp] = useState<number>(0);
  const [condition, setCondition] = useState<BookCondition>('Good');
  const [readingStatus, setReadingStatus] = useState<ReadingStatus>('UNREAD');
  const [location, setLocation] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { existingGenres, genreCounts } = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const b of books) {
      if (!b.genre) continue;
      for (const g of b.genre.split(',').map((s) => s.trim()).filter(Boolean)) {
        counts[g] = (counts[g] || 0) + 1;
      }
    }
    const list = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
    return { existingGenres: list, genreCounts: counts };
  }, [books]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanLoopActiveRef = useRef<boolean>(false);
  const scanTimerRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const cameraSessionRef = useRef<number>(0);
  const startDelayRef = useRef<number | null>(null);

  // Stop camera when modal is closed and on unmount
  useEffect(() => {
    if (!scannerOpen) {
      stopCamera();
      setCameraActive(false);
      setCameraError(null);
    }
  }, [scannerOpen]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, []);

  const getActiveVideoTrack = (): MediaStreamTrack | null => {
    return streamRef.current?.getVideoTracks()?.[0] ?? null;
  };

  const stopCamera = async (invalidateSession = true) => {
    if (invalidateSession) {
      cameraSessionRef.current += 1;
    }
    if (startDelayRef.current !== null) {
      window.clearTimeout(startDelayRef.current);
      startDelayRef.current = null;
    }
    scanLoopActiveRef.current = false;
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setZoomRange(null);
    setZoomLevel(1);
  };

  const toggleTorch = async () => {
    const track = getActiveVideoTrack();
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as any] });
      setTorchOn(next);
    } catch (err) {
      console.warn('Torch toggle not supported:', err);
    }
  };

  const cycleZoom = async () => {
    const track = getActiveVideoTrack();
    if (!track || !zoomRange) return;
    const candidates = [1, 1.5, 2].filter((z) => z >= zoomRange.min && z <= zoomRange.max);
    if (candidates.length <= 1) return;
    const idx = candidates.findIndex((z) => Math.abs(z - zoomLevel) < 0.1);
    const nextZoom = candidates[(idx + 1) % candidates.length];
    try {
      await track.applyConstraints({ advanced: [{ zoom: nextZoom } as any] });
      setZoomLevel(nextZoom);
    } catch (err) {
      console.warn('Zoom not supported:', err);
    }
  };

  const handleDetectedRawBarcode = (raw: string): boolean => {
    const validIsbn = extractValidIsbn(raw);
    if (!validIsbn) return false;
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([80, 40, 80]);
    }
    stopCamera();
    setCameraActive(false);
    handleIsbnIdentified(validIsbn);
    return true;
  };

  const startCamera = async (preferredDeviceId?: string) => {
    setCameraError(null);
    setCameraActive(true);

    // Ensure self-hosted zxing-cpp WASM binary is used
    prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) =>
          path.endsWith('.wasm') ? '/wasm/zxing_reader.wasm' : prefix + path,
      },
    });

    // Wait for <video> element to mount
    const sessionId = ++cameraSessionRef.current;
    startDelayRef.current = window.setTimeout(async () => {
      startDelayRef.current = null;
      if (cameraSessionRef.current !== sessionId) return;
      try {
        await stopCamera(false);
        if (cameraSessionRef.current !== sessionId) return;

        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera API unavailable in this browser.');
        }

        const videoConstraint: MediaTrackConstraints = preferredDeviceId
          ? {
              deviceId: { exact: preferredDeviceId },
              width: { min: 640, ideal: 1920 },
              height: { min: 480, ideal: 1080 },
            }
          : {
              facingMode: { ideal: 'environment' },
              width: { min: 640, ideal: 1920 },
              height: { min: 480, ideal: 1080 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraint,
          audio: false,
        });
        if (cameraSessionRef.current !== sessionId) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;

        const videoEl = videoRef.current;
        if (!videoEl) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        videoEl.srcObject = stream;
        await videoEl.play();

        const track = getActiveVideoTrack();
        const currentDeviceId = track?.getSettings?.().deviceId || null;
        setActiveCameraId(currentDeviceId);

        // Enumerate rear/available cameras so multi-lens phones can switch lenses
        if (navigator.mediaDevices?.enumerateDevices) {
          navigator.mediaDevices
            .enumerateDevices()
            .then((devices) => {
              const cams = devices.filter((d) => d.kind === 'videoinput');
              const rearCams = cams.filter((d) => !/front|user|facetime/i.test(d.label));
              setAvailableCameras(rearCams.length > 0 ? rearCams : cams);
            })
            .catch(() => {});
        }

        // Apply continuous autofocus & inspect torch/zoom capabilities
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as any;
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            track.applyConstraints({ advanced: [{ focusMode: 'continuous' } as any] }).catch(() => {});
          }
          if (caps.torch) {
            setTorchSupported(true);
          }
          if (caps.zoom && typeof caps.zoom.min === 'number' && typeof caps.zoom.max === 'number' && caps.zoom.max > caps.zoom.min) {
            setZoomRange({ min: caps.zoom.min, max: caps.zoom.max });
          }
        }

        // Use zxing-cpp WebAssembly BarcodeDetector (handles 360deg rotation, glare, and EAN-13+5)
        const wasmDetector = new WasmBarcodeDetector({
          formats: ['ean_13', 'upc_a', 'code_128'],
        });

        scanLoopActiveRef.current = true;
        let tick = 0;

        const runScanTick = async () => {
          if (!scanLoopActiveRef.current || !videoRef.current) return;
          const v = videoRef.current;

          if (v.readyState >= 2 && v.videoWidth > 0) {
            try {
              // 1. Direct full-frame WASM detection on live <video>
              const barcodes = await wasmDetector.detect(v);
              for (const b of barcodes) {
                if (b?.rawValue && handleDetectedRawBarcode(b.rawValue)) return;
              }

              // 2. Every other tick, also scan a cropped center band via lossless ImageData
              if (tick % 2 === 1) {
                if (!canvasRef.current) canvasRef.current = document.createElement('canvas');
                const c = canvasRef.current;
                const sw = Math.floor(v.videoWidth * 0.85);
                const sh = Math.floor(v.videoHeight * 0.5);
                const sx = Math.floor(v.videoWidth * 0.075);
                const sy = Math.floor(v.videoHeight * 0.25);
                c.width = sw;
                c.height = sh;
                const ctx = c.getContext('2d', { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(v, sx, sy, sw, sh, 0, 0, sw, sh);
                  const imgData = ctx.getImageData(0, 0, sw, sh);
                  const cropBarcodes = await wasmDetector.detect(imgData);
                  for (const b of cropBarcodes) {
                    if (b?.rawValue && handleDetectedRawBarcode(b.rawValue)) return;
                  }
                }
              }
            } catch {
              // Ignore transient frame errors
            }
            tick += 1;
          }

          if (scanLoopActiveRef.current) {
            scanTimerRef.current = window.setTimeout(runScanTick, 140);
          }
        };

        scanTimerRef.current = window.setTimeout(runScanTick, 180);
      } catch (err: any) {
        console.error('Failed to start camera:', err);
        setCameraError(
          err.message ||
            'Camera permission denied or camera unavailable. You can enter the ISBN manually or scan from a photo below.'
        );
        setCameraActive(false);
      }
    }, 100);
  };

  const switchCameraLens = () => {
    if (availableCameras.length <= 1) return;
    const idx = availableCameras.findIndex((c) => c.deviceId === activeCameraId);
    const nextCam = availableCameras[(idx + 1) % availableCameras.length];
    if (nextCam?.deviceId) {
      startCamera(nextCam.deviceId);
    }
  };

  const refocusCamera = () => {
    const track = getActiveVideoTrack();
    if (!track || typeof track.getCapabilities !== 'function') return;
    const caps = track.getCapabilities() as any;
    if (Array.isArray(caps.focusMode)) {
      const mode = caps.focusMode.includes('continuous') ? 'continuous' : caps.focusMode[0];
      if (mode) {
        track.applyConstraints({ advanced: [{ focusMode: mode } as any] }).catch(() => {});
      }
    }
  };

  const handlePhotoScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setCameraError(null);
    setErrorMsg(null);
    try {
      await stopCamera();
      setCameraActive(false);

      prepareZXingModule({
        overrides: {
          locateFile: (path: string, prefix: string) =>
            path.endsWith('.wasm') ? '/wasm/zxing_reader.wasm' : prefix + path,
        },
      });

      const wasmDetector = new WasmBarcodeDetector({
        formats: ['ean_13', 'upc_a', 'code_128'],
      });

      let barcodes = [];
      if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(file);
        try {
          barcodes = await wasmDetector.detect(bitmap);
        } finally {
          bitmap.close?.();
        }
      } else {
        const imgUrl = URL.createObjectURL(file);
        try {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = imgUrl;
          });
          barcodes = await wasmDetector.detect(img);
        } finally {
          URL.revokeObjectURL(imgUrl);
        }
      }

      const validIsbn =
        barcodes.map((b) => extractValidIsbn(b.rawValue)).find(Boolean) || '';

      if (!validIsbn) {
        setCameraError('Could not read a valid ISBN from that photo. Try a sharper, well-lit close-up.');
        return;
      }
      handleIsbnIdentified(validIsbn);
    } catch (err) {
      console.warn('Photo barcode scan failed:', err);
      setCameraError('No barcode detected in photo. Ensure the ISBN barcode is sharp, well-lit, and in focus.');
    }
  };

  // Lookup metadata from Google Books, Apple Books, and Open Library
  const lookupMetadata = async (isbn: string) => {
    const clean = isbn.replace(/[^0-9X]/gi, '').trim();
    if (clean.length < 9) return;

    // Derive counterpart ISBN immediately so both are present
    let i10 = isbn10;
    let i13 = isbn13;
    if (clean.length === 13) {
      i13 = clean;
      if (!i10) i10 = deriveIsbn10(clean) || '';
    } else if (clean.length === 10) {
      i10 = clean;
      if (!i13) i13 = deriveIsbn13(clean) || '';
    }
    if (i10) setIsbn10(i10);
    if (i13) setIsbn13(i13);

    setLookingUp(true);
    let foundTitle = '';
    let foundRp = 0;

    try {
      // 1. Google Books API (best for Retail MRP, categories, publisher, both ISBNs)
      try {
        const gbRes = await fetch(
          `https://www.googleapis.com/books/v1/volumes?q=isbn:${clean}`
        );
        if (gbRes.ok) {
          const data = await gbRes.json();
          if (data.items && data.items.length > 0) {
            const item = data.items[0];
            const info = item.volumeInfo || {};
            const saleInfo = item.saleInfo || {};

            if (info.title) {
              setTitle(info.title);
              foundTitle = info.title;
            }
            if (info.authors && info.authors.length > 0) {
              setAuthors(info.authors.join(', '));
            }
            if (info.categories && info.categories.length > 0) {
              const cleaned = parseAndNormalizeGenres(info.categories as string[], existingGenres).slice(0, 3);
              if (cleaned.length > 0) setGenre(cleaned.join(', '));
            }
            if (info.publisher) {
              setPublisher(info.publisher);
            }
            if (info.publishedDate) {
              const yr = parseInt(info.publishedDate.substring(0, 4));
              if (!isNaN(yr)) setPubYear(yr);
            }
            if (typeof info.pageCount === 'number' && info.pageCount > 0) {
              setPageCount(info.pageCount);
            }
            if (typeof info.description === 'string' && info.description.trim()) {
              setDescription(info.description.replace(/<[^>]*>/g, '').trim());
            }
            if (typeof (info.previewLink || info.infoLink) === 'string') {
              setPreviewLink((info.previewLink || info.infoLink).replace('http://', 'https://'));
            }
            if (typeof info.averageRating === 'number' && info.averageRating > 0) {
              setCommunityRating(info.averageRating);
            }
            if (typeof info.ratingsCount === 'number' && info.ratingsCount > 0) {
              setCommunityRatingCount(info.ratingsCount);
            }
            const applyGoogleDimensions = (dims: any) => {
              if (!dims) return;
              const parseMm = (raw?: string): number | undefined => {
                if (!raw || typeof raw !== 'string') return undefined;
                const val = parseFloat(raw);
                if (isNaN(val) || val <= 0) return undefined;
                return raw.toLowerCase().includes('cm') ? Math.round(val * 10) : Math.round(val);
              };
              const h = parseMm(dims.height);
              const t = parseMm(dims.thickness);
              if (h && h >= 50 && h <= 600) setHeightMm(h);
              if (t && t >= 2 && t <= 200) setThicknessMm(t);
            };

            if (info.dimensions) {
              applyGoogleDimensions(info.dimensions);
            } else if (item.id) {
              // Google Books search endpoint omits dimensions; fetch individual volume detail
              try {
                const detailRes = await fetch(
                  `https://www.googleapis.com/books/v1/volumes/${encodeURIComponent(item.id)}`
                );
                if (detailRes.ok) {
                  const detailData = await detailRes.json();
                  applyGoogleDimensions(detailData?.volumeInfo?.dimensions);
                }
              } catch {
                // Non-fatal
              }
            }

            // Extract industry identifiers (ISBN-10 & ISBN-13)
            if (info.industryIdentifiers && Array.isArray(info.industryIdentifiers)) {
              for (const id of info.industryIdentifiers) {
                if (id.type === 'ISBN_10' && id.identifier) {
                  setIsbn10(id.identifier);
                  i10 = id.identifier;
                } else if (id.type === 'ISBN_13' && id.identifier) {
                  setIsbn13(id.identifier);
                  i13 = id.identifier;
                }
              }
            }

            // Extract Verified Retail Price (MRP) from Google Books saleInfo
            const listPrice = saleInfo.listPrice?.amount || saleInfo.retailPrice?.amount;
            if (listPrice && typeof listPrice === 'number' && listPrice > 0) {
              foundRp = Math.round(listPrice);
              setRp(foundRp);
            }

            // Image cover
            const rawImg =
              info.imageLinks?.extraLarge ||
              info.imageLinks?.large ||
              info.imageLinks?.medium ||
              info.imageLinks?.thumbnail ||
              info.imageLinks?.smallThumbnail;
            if (rawImg) {
              setCoverUrl(rawImg.replace(/^http:\/\//i, 'https://'));
            }
          }
        }
      } catch (gbErr) {
        console.warn('Google Books lookup notice:', gbErr);
      }

      // 2. Apple Books Search fallback (country=IN) for price & artwork if needed
      if (foundRp === 0 || !foundTitle) {
        try {
          const appleRes = await fetch(
            `https://itunes.apple.com/search?term=${encodeURIComponent(clean)}&country=IN&media=ebook&limit=1`
          );
          if (appleRes.ok) {
            const appleData = await appleRes.json();
            if (appleData.results && appleData.results.length > 0) {
              const item = appleData.results[0];
              if (!foundTitle && item.trackName) {
                setTitle(item.trackName);
                foundTitle = item.trackName;
              }
              if (item.artistName) setAuthors((prev) => prev || item.artistName);
              if (item.primaryGenreName) {
                const appleNorm = parseAndNormalizeGenres([item.primaryGenreName], existingGenres);
                if (appleNorm.length > 0) setGenre((prev) => prev || appleNorm.join(', '));
              }
              if (foundRp === 0 && item.price && typeof item.price === 'number' && item.price > 0) {
                foundRp = Math.round(item.price);
                setRp(foundRp);
              }
              if (item.artworkUrl100) {
                setCoverUrl((prev) => prev || item.artworkUrl100.replace('100x100bb', '600x600bb'));
              }
            }
          }
        } catch (appleErr) {
          console.warn('Apple Books lookup notice:', appleErr);
        }
      }

      // 3. Open Library fallback for extra details, ISBN-10, ISBN-13
      try {
        const olRes = await fetch(
          `https://openlibrary.org/api/books?bibkeys=ISBN:${clean}&format=json&jscmd=data`
        );
        if (olRes.ok) {
          const data = await olRes.json();
          const item = data[`ISBN:${clean}`];
          if (item) {
            if (!foundTitle && item.title) {
              setTitle(item.title);
              foundTitle = item.title;
            }
            if (item.authors && item.authors.length > 0) {
              setAuthors((prev) => prev || item.authors.map((a: any) => a.name).join(', '));
            }
            if (item.subjects && item.subjects.length > 0) {
              const rawOl = (item.subjects as Array<{ name?: string }>)
                .map((s) => (s.name || '').trim())
                .filter(Boolean)
                .slice(0, 4);
              const olGenres = parseAndNormalizeGenres(rawOl, existingGenres).slice(0, 3);
              if (olGenres.length > 0) setGenre((prev) => prev || olGenres.join(', '));
            }
            if (item.publishers && item.publishers.length > 0) {
              setPublisher((prev) => prev || item.publishers[0].name);
            }
            if (typeof item.number_of_pages === 'number' && item.number_of_pages > 0) {
              setPageCount((prev) => prev || item.number_of_pages);
            }
            if (item.identifiers) {
              if (item.identifiers.isbn_10 && item.identifiers.isbn_10.length > 0) {
                setIsbn10((prev) => prev || item.identifiers.isbn_10[0]);
              }
              if (item.identifiers.isbn_13 && item.identifiers.isbn_13.length > 0) {
                setIsbn13((prev) => prev || item.identifiers.isbn_13[0]);
              }
            }
            if (item.cover?.large || item.cover?.medium) {
              setCoverUrl((prev) => prev || item.cover.large || item.cover.medium);
            }
          }
        }
      } catch (olErr) {
        console.warn('Open Library lookup notice:', olErr);
      }

      // 4. Default cover fallback if still empty
      setCoverUrl((prev) => prev || `https://covers.openlibrary.org/b/isbn/${clean}-L.jpg`);

      if (foundTitle) {
        addToast(
          `Found "${foundTitle}"${foundRp > 0 ? ` (MRP ₹${foundRp})` : ''}!`,
          'success'
        );
      } else {
        addToast(`ISBN identified: ${clean}. Confirm book details to save.`, 'info');
      }
    } catch (err) {
      console.warn('Metadata lookup error:', err);
    } finally {
      setLookingUp(false);
    }
  };

  const handleIsbnIdentified = (isbn: string) => {
    const cleanIsbn = isbn.replace(/[^0-9X]/gi, '').trim();
    setScannedIsbn(cleanIsbn);

    let i10 = '';
    let i13 = '';
    if (cleanIsbn.length === 13) {
      i13 = cleanIsbn;
      i10 = deriveIsbn10(cleanIsbn) || '';
    } else if (cleanIsbn.length === 10) {
      i10 = cleanIsbn;
      i13 = deriveIsbn13(cleanIsbn) || '';
    }
    setIsbn10(i10);
    setIsbn13(i13);

    // Duplicate check in existing catalogue
    const match = books.find(
      (b) =>
        (b.isbn_13 && b.isbn_13.replace(/[^0-9X]/gi, '') === cleanIsbn) ||
        (b.isbn_10 && b.isbn_10.replace(/[^0-9X]/gi, '') === cleanIsbn) ||
        (i10 && b.isbn_10 && b.isbn_10.replace(/[^0-9X]/gi, '') === i10) ||
        (i13 && b.isbn_13 && b.isbn_13.replace(/[^0-9X]/gi, '') === i13)
    );
    const alcoveMatch = !match
      ? (alcoveOverview?.shared_books || []).find(
          (b) =>
            (b.isbn_13 && b.isbn_13.replace(/[^0-9X]/gi, '') === cleanIsbn) ||
            (b.isbn_10 && b.isbn_10.replace(/[^0-9X]/gi, '') === cleanIsbn) ||
            (i10 && b.isbn_10 && b.isbn_10.replace(/[^0-9X]/gi, '') === i10) ||
            (i13 && b.isbn_13 && b.isbn_13.replace(/[^0-9X]/gi, '') === i13)
        )
      : null;

    if (match) {
      setDuplicateBook(match);
      addToast(`Notice: Volume already in collection (${match.book_id})`, 'info');
    } else if (alcoveMatch) {
      setDuplicateBook({
        book_id: `Alcove (ex/${alcoveMatch.owner_username})`,
        title: alcoveMatch.title,
        reading_status: alcoveMatch.my_reading_status,
      });
      addToast(`Already in Family Alcove (owned by ex/${alcoveMatch.owner_username})`, 'info');
    } else {
      setDuplicateBook(null);
    }

    // Auto-fetch metadata
    lookupMetadata(cleanIsbn);
  };

  const handleSaveBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setErrorMsg('Book title is required.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    const token = authToken || undefined;

    const finalIsbn13 = isbn13.trim() || (scannedIsbn.length === 13 ? scannedIsbn : deriveIsbn13(scannedIsbn) || undefined);
    const finalIsbn10 = isbn10.trim() || (scannedIsbn.length === 10 ? scannedIsbn : deriveIsbn10(scannedIsbn) || undefined);

    try {
      const created = await createBook(
        {
          title: title.trim(),
          authors: authors.trim() || undefined,
          genre: genre.trim() || undefined,
          publisher: publisher.trim() || undefined,
          publication_year: pubYear || undefined,
          page_count: pageCount || undefined,
          description: description.trim() || undefined,
          preview_link: previewLink.trim() || undefined,
          community_rating: communityRating || undefined,
          community_rating_count: communityRatingCount || undefined,
          height_mm: heightMm || undefined,
          thickness_mm: thicknessMm || undefined,
          cover_url: coverUrl.trim() || undefined,
          isbn_13: finalIsbn13,
          isbn_10: finalIsbn10,
          purchase_price: purchasePrice,
          rp: rp,
          condition,
          reading_status: readingStatus,
          location,
        },
        token
      );
      addToast(`Added "${created.title}" to catalogue!`, 'success');
      await loadBooks(true);
      setScannerOpen(false);
    } catch (err: any) {
      if (err.message && err.message.includes('401')) {
        setErrorMsg('Please sign in to add books to your library.');
      } else {
        setErrorMsg(err.message || 'Failed to save book.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <AnimatePresence>
      {scannerOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center p-0">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={() => setScannerOpen(false)}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs"
          />
          <motion.div
            initial={{ opacity: 0, y: '100%' }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: '100%' }}
            transition={{ type: 'spring', damping: 28, stiffness: 300 }}
            className="relative z-10 w-full sm:max-w-lg bg-canvas dark:bg-canvas-dark border-t border-rule dark:border-rule-dark rounded-t-3xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
            role="dialog"
            aria-modal="true"
            aria-labelledby="scanner-modal-title"
          >
            {/* Drawer Pull Handle */}
            <div className="w-10 h-1 bg-ink-muted/30 rounded-full mx-auto mt-2.5 mb-1 shrink-0" />

            {/* Header */}
            <div className="flex items-center justify-between px-4 sm:px-5 py-3 border-b border-rule dark:border-rule-dark bg-surface/50 dark:bg-surface-dark/50 shrink-0">
              <div className="flex items-center gap-2">
                <Camera className="text-accent dark:text-accent-dark h-5 w-5 shrink-0" />
                <div>
                  <h2 id="scanner-modal-title" className="font-serif text-base sm:text-lg font-medium text-ink dark:text-ink-dark leading-tight">
                    Scan ISBN Barcode / Add Volume
                  </h2>
                  <p className="text-3xs text-ink-muted">PWA Rear Camera Scanner & Auto-Lookup</p>
                </div>
              </div>
              <button
                onClick={() => setScannerOpen(false)}
                className="p-1 rounded-lg text-ink-muted hover:text-ink hover:bg-surface dark:hover:bg-surface-dark transition-colors"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

        <div className="p-4 sm:p-5 space-y-3.5 overflow-y-auto">
          {errorMsg && (
            <div className="p-2.5 text-xs rounded-xl bg-red-100 dark:bg-red-950/40 text-red-800 dark:text-red-400 border border-red-200">
              {errorMsg}
            </div>
          )}

          {cameraError && (
            <div className="p-2.5 text-xs rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/40 text-amber-800 dark:text-amber-300">
              {cameraError}
            </div>
          )}

          {/* Hidden photo file input */}
          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={handlePhotoScan}
            className="hidden"
          />

          {/* Active Camera Viewfinder */}
          {cameraActive ? (
            <div className="space-y-2">
              <div
                onClick={refocusCamera}
                className="relative w-full rounded-2xl overflow-hidden border border-rule dark:border-rule-dark bg-black shadow-inner h-[260px] flex items-center justify-center cursor-pointer"
                title="Tap to refocus camera"
              >
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  autoPlay
                  className="w-full h-full object-cover rounded-2xl"
                />
                {/* Aiming Reticle */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-[88%] max-w-[320px] h-[150px] border-2 border-accent/80 rounded-xl relative shadow-lg bg-accent/5">
                    {/* Animated scanning laser line */}
                    <div className="w-full h-0.5 bg-accent/90 shadow-[0_0_10px_rgba(180,83,9,0.9)] absolute top-1/2 -translate-y-1/2 animate-pulse" />
                    <span className="absolute -bottom-6 left-1/2 -translate-x-1/2 text-3xs font-medium text-white/95 bg-black/75 backdrop-blur-xs px-2.5 py-0.5 rounded-full whitespace-nowrap">
                      Any angle &bull; Tap screen to refocus
                    </span>
                  </div>
                </div>
                {/* Camera Hardware Controls (Lens Switch, Torch & Zoom) */}
                {(torchSupported || zoomRange || availableCameras.length > 1) && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute top-2.5 right-2.5 flex items-center gap-1.5"
                  >
                    {availableCameras.length > 1 && (
                      <button
                        type="button"
                        onClick={switchCameraLens}
                        className="px-2 py-1 rounded-full bg-black/65 text-white text-3xs font-medium flex items-center gap-1 hover:bg-black/85 transition-colors cursor-pointer"
                        title="Switch rear camera lens (helps if close-up is blurry)"
                      >
                        <SwitchCamera size={12} />
                        <span>Lens</span>
                      </button>
                    )}
                    {zoomRange && (
                      <button
                        type="button"
                        onClick={cycleZoom}
                        className="px-2 py-1 rounded-full bg-black/65 text-white text-3xs font-mono font-medium flex items-center gap-1 hover:bg-black/85 transition-colors cursor-pointer"
                        title="Cycle camera zoom (helps macro focus)"
                      >
                        <ZoomIn size={12} />
                        <span>{zoomLevel}x</span>
                      </button>
                    )}
                    {torchSupported && (
                      <button
                        type="button"
                        onClick={toggleTorch}
                        className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                          torchOn
                            ? 'bg-accent text-white'
                            : 'bg-black/65 text-white hover:bg-black/85'
                        }`}
                        title="Toggle flashlight"
                      >
                        <Flashlight size={13} />
                      </button>
                    )}
                  </div>
                )}
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    setCameraActive(false);
                  }}
                  className="flex-1 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark hover:bg-rule/40 text-xs font-medium text-ink-secondary cursor-pointer"
                >
                  Close Camera
                </button>
                <button
                  type="button"
                  onClick={() => photoInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark hover:border-accent text-xs font-medium text-ink-secondary flex items-center gap-1.5 cursor-pointer"
                  title="Capture a sharp photo instead"
                >
                  <ImageIcon size={13} />
                  <span>Use Photo</span>
                </button>
              </div>
            </div>
          ) : (
            /* Open Camera & Photo Fallback Buttons */
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => startCamera()}
                className="flex-1 py-3 px-4 rounded-xl border border-dashed border-accent/50 dark:border-accent-dark/40 bg-accent-subtle dark:bg-accent-dark-subtle hover:bg-accent/10 flex items-center justify-center gap-2 text-xs font-medium text-accent dark:text-accent-dark transition-all cursor-pointer"
              >
                <Camera size={16} />
                <span>Scan with Camera</span>
              </button>
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="py-3 px-3.5 rounded-xl border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark hover:border-accent flex items-center justify-center gap-1.5 text-xs font-medium text-ink-secondary hover:text-accent transition-all cursor-pointer"
                title="Take or upload a crisp photo of the ISBN barcode"
              >
                <ImageIcon size={15} />
                <span>Photo</span>
              </button>
            </div>
          )}

          {/* Manual ISBN Input & Auto-Lookup */}
          <div className="space-y-1">
            <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted flex items-center justify-between">
              <span>ISBN-10 or ISBN-13</span>
              {lookingUp && (
                <span className="inline-flex items-center gap-1 text-accent animate-pulse font-normal lowercase">
                  <RefreshCw size={10} className="animate-spin" />
                  fetching book details...
                </span>
              )}
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="e.g. 9780007119356"
                value={scannedIsbn}
                onChange={(e) => setScannedIsbn(e.target.value)}
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs font-mono focus:outline-none focus:border-accent"
              />
              <button
                type="button"
                onClick={() => handleIsbnIdentified(scannedIsbn.replace(/[^0-9X]/gi, '').trim())}
                disabled={lookingUp || !scannedIsbn.trim()}
                className="px-3 py-1.5 rounded-lg bg-surface dark:bg-surface-dark border border-rule dark:border-rule-dark hover:border-accent text-xs font-medium flex items-center gap-1 transition-colors"
                title="Lookup details via Open Library & Google Books"
              >
                <Search size={13} />
                <span>Lookup</span>
              </button>
            </div>
          </div>

          {/* Duplicate ISBN Warning */}
          {duplicateBook && (
            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/40 text-amber-800 dark:text-amber-300 text-xs flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Potential Duplicate Detected!</p>
                <p className="text-2xs mt-0.5">
                  ISBN matches <strong className="font-mono">{duplicateBook.book_id}</strong>: "{duplicateBook.title}" ({duplicateBook.reading_status}).
                </p>
              </div>
            </div>
          )}

          {/* Review-Before-Save Form */}
          <form onSubmit={handleSaveBook} className="space-y-2.5 pt-2 border-t border-rule/60">
            {/* ISBN-13 and ISBN-10 Dual Identification */}
            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted font-sans flex items-center justify-between">
                  <span>ISBN-13</span>
                  {isbn13 && <span className="text-emerald-600 dark:text-emerald-400 font-normal lowercase">saved</span>}
                </label>
                <input
                  type="text"
                  value={isbn13}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    setIsbn13(val);
                    if (val.length === 13 && !isbn10) {
                      const d10 = deriveIsbn10(val);
                      if (d10) setIsbn10(d10);
                    }
                  }}
                  placeholder="978..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                />
              </div>
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted font-sans flex items-center justify-between">
                  <span>ISBN-10</span>
                  {isbn10 && <span className="text-emerald-600 dark:text-emerald-400 font-normal lowercase">saved</span>}
                </label>
                <input
                  type="text"
                  value={isbn10}
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    setIsbn10(val);
                    if (val.length === 10 && !isbn13) {
                      const d13 = deriveIsbn13(val);
                      if (d13) setIsbn13(d13);
                    }
                  }}
                  placeholder="0..."
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                Title *
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Book title"
                className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                  Author
                </label>
                <input
                  type="text"
                  value={authors}
                  onChange={(e) => setAuthors(e.target.value)}
                  placeholder="Author"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                />
              </div>
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                  Categories / Genres
                </label>
                <GenrePicker
                  value={genre}
                  onChange={setGenre}
                  existingGenres={existingGenres}
                  genreCounts={genreCounts}
                />
              </div>
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted flex items-center justify-between">
                  <span>Page Count</span>
                  {pageCount && pageCount > 0 && (
                    <span className="text-emerald-600 dark:text-emerald-400 font-normal">auto-filled</span>
                  )}
                </label>
                <input
                  type="number"
                  min="1"
                  max="50000"
                  value={pageCount ?? ''}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    setPageCount(Number.isNaN(v) || v <= 0 ? undefined : v);
                  }}
                  placeholder="e.g. 320"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs font-mono focus:outline-none focus:border-accent"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2 font-mono">
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted font-sans">
                  Purchase Cost (₹)
                </label>
                <input
                  type="number"
                  min="0"
                  value={purchasePrice}
                  onChange={(e) => setPurchasePrice(parseFloat(e.target.value) || 0)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                />
              </div>
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted font-sans flex items-center justify-between">
                  <span>Retail MRP (₹)</span>
                  {rp > 0 && (
                    <span className="text-emerald-600 dark:text-emerald-400 font-normal lowercase">auto-fetched</span>
                  )}
                </label>
                <input
                  type="number"
                  min="0"
                  value={rp}
                  onChange={(e) => setRp(parseFloat(e.target.value) || 0)}
                  placeholder="e.g. 499"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent font-mono font-medium"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                  Condition
                </label>
                <select
                  value={condition}
                  onChange={(e) => setCondition(e.target.value as BookCondition)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                >
                  <option value="New">New</option>
                  <option value="Good">Good</option>
                  <option value="Fair">Fair</option>
                  <option value="Damaged">Damaged</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                  Status
                </label>
                <select
                  value={readingStatus}
                  onChange={(e) => setReadingStatus(e.target.value as ReadingStatus)}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
                >
                  <option value="UNREAD">UNREAD</option>
                  <option value="READING">READING</option>
                  <option value="COMPLETED">COMPLETED</option>
                </select>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-3xs uppercase tracking-wider font-medium text-ink-muted">
                Shelf Location
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="e.g. Home Shelf, Desk Rack"
                className="w-full px-2.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark bg-surface dark:bg-surface-dark text-xs focus:outline-none focus:border-accent"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2 pb-4 sm:pb-2">
              <button
                type="button"
                onClick={() => setScannerOpen(false)}
                className="px-3.5 py-1.5 rounded-lg border border-rule dark:border-rule-dark text-xs font-medium text-ink-secondary hover:bg-surface"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-xs font-medium transition-all shadow-xs"
              >
                {saving ? (
                  <>
                    <RefreshCw size={13} className="animate-spin text-white" />
                    <span>Adding to library...</span>
                  </>
                ) : (
                  <>
                    <Check size={14} />
                    <span>Save to Library</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
