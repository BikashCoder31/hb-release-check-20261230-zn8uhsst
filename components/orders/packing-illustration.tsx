import {
  packingIllustrations,
  type Illustration,
} from '@/lib/control-centre/packing-examples';

// These drawings have no file or network sources. The caption also gives
// the full instruction to anyone who cannot see the drawing.
const drawings = {
  wrap: (
    <>
      <path d="M17 42 47 23 94 48 60 89Z" fill="#fff" />
      <path d="M65 39q28-5 13 15l-13 5" fill="none" strokeWidth="5" />
      <path d="M35 31h35l-5 34q-13 6-26 0Z" fill="#85c7bc" />
      <ellipse cx="52.5" cy="31" rx="17.5" ry="5" fill="#fff" />
      <path d="m17 42 35 12 29 23-21 12Z" fill="#fff" />
      <path d="M101 54h18m-7-7 7 7-7 7" stroke="#a8232e" strokeWidth="3" />
      <path d="m135 33 23-13 17 6 15-3 8 24-6 32-27 8-26-7Z" fill="#fff" />
      <path
        d="m135 33 40 18 15-28m-51 57 36-29 17 28m-34-59 17 31"
        fill="none"
      />
      <path d="m157 40 21 11-6 12-21-10Z" fill="#e7b565" />
    </>
  ),
  cushion: (
    <>
      <path
        d="M44 22 26 11h164l-18 11m-128 62L26 95h164l-18-11"
        fill="#cf9563"
      />
      <path d="M44 22 9 16v74l35-6m128-62 35-6v74l-35-6" fill="#edc590" />
      <rect x="44" y="22" width="128" height="62" fill="#905638" />
      <path
        d="m46 28 19-4 9 6 19-6 17 4 21-5 10 6 19-6 10 10-7 18 7 18-11 13-19-5-12 6-18-5-19 5-15-5-13 5-17-9 5-19Z"
        fill="#fff"
      />
      <path
        d="m65 24 6 17-10 5 13 13-10 4 12 15m65-49-6 9 14 6-7 15 12 5-14 13"
        fill="none"
      />
      <rect x="80" y="34" width="56" height="38" rx="6" fill="#85c7bc" />
      <path d="M80 53h56m-28-19v38" fill="none" />
    </>
  ),
  seal: (
    <>
      <rect x="44" y="18" width="128" height="72" rx="2" fill="#edc590" />
      <path d="M44 54h128" />
      <path
        d="M46 54h124M53 19v70m110-70v70"
        stroke="#357567"
        strokeWidth="14"
        strokeLinecap="butt"
      />
      <path
        d="M48 54h120M53 22v64m110-64v64"
        stroke="#fff"
        strokeWidth="1.5"
        strokeDasharray="4 4"
      />
      <path
        d="M14 54h19m-7-7 7 7-7 7m176-7h-19m7-7-7 7 7 7"
        stroke="#a8232e"
        strokeWidth="3"
        fill="none"
      />
    </>
  ),
};

export function PackingIllustration({
  illustration,
}: {
  illustration: Illustration;
}) {
  return (
    <figure className="mb-3 w-full max-w-60 rounded-lg bg-[#f8f4eb] p-2 text-sm text-[#493728]">
      <svg
        aria-hidden="true"
        className="w-full"
        viewBox="0 0 216 108"
        stroke="#493728"
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        {drawings[illustration]}
      </svg>
      <figcaption>
        <strong>Illustration</strong> ·{' '}
        {packingIllustrations[illustration].caption}
      </figcaption>
    </figure>
  );
}
