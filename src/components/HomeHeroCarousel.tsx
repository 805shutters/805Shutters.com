"use client";

import Image from "next/image";
import { useEffect, useRef, useState } from "react";

export type HomeHeroSlide = {
  label?: string;
  tagline?: string;
  image: string;
  imageAlt: string;
  video?: string;
};

type HomeHeroCarouselProps = {
  slides: HomeHeroSlide[];
  aboveFold?: boolean;
  rotationIntervalMs?: number;
  mobileSlides?: HomeHeroSlide[];
};

type PreviewLayer = {
  image: string;
  key: number;
};

type PreviewState = {
  layers: PreviewLayer[];
  active: boolean;
};

export function HomeHeroCarousel({ slides, mobileSlides, aboveFold = true, rotationIntervalMs = 0 }: HomeHeroCarouselProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(0);
  const [isMobileHero, setIsMobileHero] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const [loadedImages, setLoadedImages] = useState<Set<string>>(() => new Set());
  const [preview, setPreview] = useState<PreviewState>({ layers: [], active: false });
  const previewKeyRef = useRef(0);
  const carouselRef = useRef<HTMLDivElement>(null);
  const renderedSlides = isMobileHero && mobileSlides?.length ? mobileSlides : slides;
  const slideCount = renderedSlides.length;

  useEffect(() => {
    const mobileHeroQuery = window.matchMedia("(max-width: 620px)");
    const syncMobileHero = () => setIsMobileHero(mobileHeroQuery.matches);

    syncMobileHero();

    if (typeof mobileHeroQuery.addEventListener === "function") {
      mobileHeroQuery.addEventListener("change", syncMobileHero);

      return () => mobileHeroQuery.removeEventListener("change", syncMobileHero);
    }

    mobileHeroQuery.addListener(syncMobileHero);

    return () => mobileHeroQuery.removeListener(syncMobileHero);
  }, []);

  useEffect(() => {
    const staticHeroQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncStaticHero = () => {
      setReduceMotion(staticHeroQuery.matches);
    };

    syncStaticHero();

    if (typeof staticHeroQuery.addEventListener === "function") {
      staticHeroQuery.addEventListener("change", syncStaticHero);

      return () => staticHeroQuery.removeEventListener("change", syncStaticHero);
    }

    staticHeroQuery.addListener(syncStaticHero);

    return () => staticHeroQuery.removeListener(syncStaticHero);
  }, []);

  useEffect(() => {
    if (slideCount === 0) {
      setActiveIndex(null);
      return;
    }

    setActiveIndex(0);
  }, [isMobileHero, slideCount]);

  useEffect(() => {
    const videos = carouselRef.current?.querySelectorAll("video");

    videos?.forEach((video) => {
      if (!reduceMotion && video.closest(".home-hero-slide")?.classList.contains("is-active")) {
        void video.play().catch(() => undefined);
      } else {
        video.pause();
      }
    });
  }, [activeIndex, isMobileHero, reduceMotion]);

  useEffect(() => {
    const showPreview = (event: Event) => {
      const image = (event as CustomEvent<{ image?: string }>).detail?.image;

      if (!image) {
        return;
      }

      setPreview((current) => {
        const top = current.layers[current.layers.length - 1];

        if (current.active && top?.image === image) {
          return current;
        }

        // Keep the still-visible top layer beneath the incoming one so
        // consecutive previews crossfade instead of flashing the hero.
        const layers = top?.image === image
          ? current.layers.slice(-1)
          : [...current.layers.slice(-1), { image, key: ++previewKeyRef.current }];

        return { layers, active: true };
      });
    };
    const clearPreview = () => setPreview((current) => (current.active ? { ...current, active: false } : current));

    window.addEventListener("805:hero-preview", showPreview);
    window.addEventListener("805:hero-preview-clear", clearPreview);

    return () => {
      window.removeEventListener("805:hero-preview", showPreview);
      window.removeEventListener("805:hero-preview-clear", clearPreview);
    };
  }, []);

  useEffect(() => {
    if (preview.active || preview.layers.length === 0) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setPreview((current) => (current.active ? current : { layers: [], active: false }));
    }, 360);

    return () => window.clearTimeout(timeout);
  }, [preview]);

  // Once the top layer's fade-in has finished covering the previous one,
  // drop the hidden lower layer. A timer (rather than animationend) keeps
  // this reliable when animations are skipped, e.g. reduced motion.
  useEffect(() => {
    if (preview.layers.length < 2) {
      return;
    }

    const timeout = window.setTimeout(() => {
      setPreview((current) =>
        current.layers.length > 1 ? { ...current, layers: current.layers.slice(-1) } : current
      );
    }, 420);

    return () => window.clearTimeout(timeout);
  }, [preview.layers]);

  useEffect(() => {
    if (!rotationIntervalMs || reduceMotion || preview.active || slideCount < 2) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      setActiveIndex((current) => {
        const next = ((current ?? 0) + 1) % slideCount;
        // Keep the current photo visible until the next photo has loaded.
        return loadedImages.has(renderedSlides[next].image) ? next : current;
      });
    }, rotationIntervalMs);
    return () => window.clearInterval(timer);
  }, [rotationIntervalMs, reduceMotion, preview.active, slideCount, renderedSlides, loadedImages]);

  const shouldLoadSlide = (index: number) => rotationIntervalMs > 0 || index === activeIndex;

  return (
    <div className="home-hero-media home-hero-carousel" aria-hidden="true" ref={carouselRef}>
      {renderedSlides.map((slide, index) => {
        const loadSlide = shouldLoadSlide(index);

        return (
          <div className={`home-hero-slide${index === activeIndex ? " is-active" : ""}`} key={slide.label || slide.video || slide.image}>
            {slide.video && loadSlide ? (
              <video autoPlay={index === activeIndex && !reduceMotion} loop muted playsInline poster={slide.image} preload={index === activeIndex ? "auto" : "none"}>
                <source src={slide.video} type="video/mp4" />
              </video>
            ) : loadSlide ? (
              <Image
                className="home-hero-image"
                src={slide.image}
                alt={slide.imageAlt}
                fill
                sizes="100vw"
                loading={aboveFold && (index === activeIndex || rotationIntervalMs > 0) ? "eager" : "lazy"}
                onLoad={() => setLoadedImages((current) => current.has(slide.image) ? current : new Set(current).add(slide.image))}
                fetchPriority={aboveFold && index === activeIndex ? "high" : "auto"}
                quality={75}
              />
            ) : null}
          </div>
        );
      })}
      {preview.layers.map((layer) => (
        <div
          className={`home-hero-preview${preview.active ? " is-active" : ""}`}
          key={layer.key}
          style={{ backgroundImage: `url(${layer.image})` }}
        />
      ))}
    </div>
  );
}
