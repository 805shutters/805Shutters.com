import type { HomeHeroSlide } from "@/components/HomeHeroCarousel";
import { homeHeroImage } from "./site-data";

// Restore the selected pre-editorial homepage stack; retired slides stay excluded.
export const residentialHomeHeroSlides: HomeHeroSlide[] = [
  { label: "Original Home Photo", image: homeHeroImage, imageAlt: "Custom shades and drapery in a bright Ventura County living room" },
  { label: "Layered Shades", tagline: "Shift from filtered light to privacy in one treatment.", image: "/images/homepage-flow/layered-kitchen-shades.webp", imageAlt: "Layered shades matched to colorful marble in a bright kitchen" },
  { label: "Shutters", tagline: "Frame the room with custom-fit shutters.", image: "/images/homepage-flow/shutters.webp", imageAlt: "Arched dining room windows fitted with white plantation shutters" }
];

export const mobileHomeHeroSlides: HomeHeroSlide[] = [
  {
    label: "Top-down, bottom-up cellular shades",
    image: "/images/homepage-flow/mobile-hero-cellular-top-down-bottom-up.jpg",
    imageAlt: "Warm reading room with top-down, bottom-up cellular shades floating in the center of three windows"
  },
  {
    label: "Roman shades",
    image: "/images/homepage-flow/mobile-hero-roman-shades.jpg",
    imageAlt: "Coastal living room with tailored natural linen Roman shades and drapery"
  },
  {
    label: "Arched plantation shutters",
    image: "/images/homepage-flow/mobile-hero-arched-shutters.jpg",
    imageAlt: "Spanish-modern living room with custom plantation shutters fitted to tall arched windows"
  },
  {
    label: "Plantation shutters",
    image: "/images/homepage-flow/mobile-hero-plantation-shutters.jpg",
    imageAlt: "Warm coastal living room with tall white plantation shutters and natural wood furnishings"
  }
];
