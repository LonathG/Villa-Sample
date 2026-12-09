'use client';
import dynamic from 'next/dynamic';

// three/webgpu touches browser APIs at import time, so the experience is client-only.
const Experience = dynamic(() => import('./Experience'), { ssr: false, loading: () => <div className="boot" /> });

export default function ExperienceLoader() {
  return <Experience />;
}
