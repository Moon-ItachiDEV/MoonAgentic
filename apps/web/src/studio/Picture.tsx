import { useEffect, useState } from "react";
export function Picture({ png, alt, opacity = 1 }: { png: Blob; alt: string; opacity?: number }) {
  const [image, put] = useState<{ blob: Blob; url: string }>();
  useEffect(() => {
    const url = URL.createObjectURL(png);
    put({ blob: png, url });
    return () => URL.revokeObjectURL(url);
  }, [png]);
  if (image?.blob !== png) return null;
  return (
    <img
      draggable={false}
      src={image.url}
      className="story-picture"
      style={{ opacity }}
      alt={alt}
    />
  );
}
