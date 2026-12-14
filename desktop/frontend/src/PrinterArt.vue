<template>
  <svg viewBox="0 0 350 282" role="img" aria-label="A4 文档打印机和气球配送小票">
    <defs>
      <linearGradient id="paper" x2="0" y2="1">
        <stop stop-color="#fff"/><stop offset=".68" stop-color="#f9fcff"/><stop offset="1" stop-color="#c0d9e0"/>
      </linearGradient>
      <linearGradient id="body" x2=".6" y2=".8">
        <stop stop-color="#fff"/><stop offset="1" stop-color="#c4e6e4"/>
      </linearGradient>
      <linearGradient id="edge" x2=".2" y2="1">
        <stop stop-color="#7eafba"/><stop offset="1" stop-color="#36666f"/>
      </linearGradient>
      <linearGradient id="box" x2="0" y2="1">
        <stop stop-color="#307779"/><stop offset="1" stop-color="#134349"/>
      </linearGradient>
      <linearGradient id="slip" x2=".1" y2="1">
        <stop stop-color="#b2c9cf"/><stop offset=".42" stop-color="#fff"/><stop offset="1" stop-color="#e8f4f7"/>
      </linearGradient>
      <filter id="shadow"><feGaussianBlur stdDeviation="9"/></filter>
      <g id="cross" fill="none" stroke="#1caa89" stroke-width="2" stroke-linecap="round">
        <path d="M0 -5V5M-5 0H5"/>
      </g>
    </defs>
    <g transform="translate(-4,1)">
      <ellipse cx="180" cy="216" rx="115" ry="25" fill="#29887b" opacity=".24" filter="url(#shadow)"/>
      <g fill="none" stroke="#6dc2ad" opacity=".48" stroke-dasharray="4 6">
        <path d="M39 161h-5q-20 0-20 20v9q0 17 18 17h45M266 46h33q20 0 20 20v25q0 21-20 21"/>
      </g>
      <use href="#cross" x="48" y="101"/><use href="#cross" x="294" y="226"/>
      <circle cx="320" cy="84" r="4.5" fill="#26ae8c"/>
      <path d="m71 132 51-46h137q11 0 17 9l29 41-36 41Z" fill="#5d9399"/>
      <path d="m93 119 16-24h156l-6 25Z" fill="#134349"/>
      <g transform="matrix(1,0,-.17,1,131,25)">
        <rect x="2" y="2" width="129" height="107" rx="6" fill="#97c5c5"/>
        <rect width="129" height="107" rx="6" fill="url(#paper)" stroke="#b9dbde"/>
        <path stroke="#149879" stroke-width="6" d="M18 20H58"/>
        <g stroke="#b8d1d6" stroke-width="3" stroke-linecap="round">
          <path d="M19 37h80M19 47h59M19 57h73M19 67h35"/>
        </g>
        <rect x="96" y="15" width="15" height="12" rx="2" fill="#cfe6e9"/>
      </g>
      <path d="M64 141q0-10 10-15l28-18q7-4 15-4h149q14 0 22 10l19 23q3 4 3 13v47q0 10-10 15l-27 14H78q-14 0-14-16Z" fill="url(#body)"/>
      <path d="M267 143q16-21 32-16l8 10q3 4 3 13v47q0 10-10 15l-27 14Z" fill="url(#edge)"/>
      <path d="M64 170H275v54l-7 4H77q-13 0-13-14Z" fill="url(#box)"/>
      <path d="m275 175 35-14v36q0 10-10 15l-25 13Z" fill="#103d43"/>
      <rect x="62" y="130" width="215" height="52" rx="14" fill="url(#body)" stroke="#b6dbd7"/>
      <path d="M87 146v20m0-10h12m0-10v20M115 148q-10-4-10 8t10 8M121 147v18h5q10-3 2-9 7-8-2-9Z" fill="none" stroke="#286768" stroke-width="3" stroke-linejoin="round"/>
      <rect x="208" y="147" rx="8" width="51" height="17" fill="#367377"/>
      <circle cx="246" cy="155.5" r="4" fill="#4bf0bb"/><path d="M218 155.5h13" stroke="#cff7ee" stroke-width="3"/>
      <rect x="88" y="191" width="164" height="18" rx="6" fill="#092d34"/>
      <path d="M103 199h136l-28 47H60Z" fill="#52848b"/>
      <path d="M103 198h135q-10 4-13 14l-8 22q-3 9-14 12H61q12-3 21-17Z" fill="url(#slip)"/>
      <path d="M122 216h77m-83 8h59m-66 8h79" stroke="#a2c6c7" stroke-width="3" stroke-linecap="round"/>
      <g transform="translate(17 15) rotate(-12 44 52)">
        <path d="M0 5Q0 0 5 0H80Q85 0 85 5V94l-7-4-7 4-7-4-7 4-7-4-7 4-7-4-7 4-7-4-7 4-7-4-8 4Z" fill="#fefefe" stroke="#aed7cd"/>
        <circle cx="43" cy="24" r="15" fill="#fe7153"/>
        <text x="43" y="30" text-anchor="middle" fill="white" font-size="17" font-weight="800">F</text>
        <text x="43" y="60" text-anchor="middle" fill="#12454a" font-size="19" font-weight="750">A-023</text>
        <path d="M13 74h58" stroke="#356c74" stroke-width="9" stroke-dasharray="2 3 1 2 4 2"/>
      </g>
    </g>
  </svg>
</template>
