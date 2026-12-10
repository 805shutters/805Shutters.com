import type { EditorialPage } from "@/lib/wordpress-editorial";
import type { ReactNode } from "react";
import { splitEditorialHero } from "@/lib/editorial-hero";
import "./wordpress-editorial.css";

export function WordPressContent({ page, studio = false, heroMedia }: { page: EditorialPage; studio?: boolean; heroMedia?: ReactNode }) {
  // HTML is sanitized by the WordPress exporter before it enters the release.
  const hero = studio && heroMedia ? splitEditorialHero(page.html) : null;
  if (hero) {
    return <div className="wp-studio">
      <div className={hero.className}>
        {heroMedia}
        <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: hero.content }} />
      </div>
      <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: hero.remainder }} />
    </div>;
  }
  return <div className={studio ? "wp-studio" : "wp-article"} dangerouslySetInnerHTML={{ __html: page.html }} />;
}
