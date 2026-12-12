import type { ForecastCorridor, WeatherLayer } from "./api";

export const forecastStyles = {
  wind: {
    label: "Wind",
    unit: "mph",
    maximum: 55,
    ticks: [25, 35, 45, 55],
    colors: ["#edf5ff", "#abcafa", "#6282d7", "#4a3db3", "#35236e"],
  },
  rain: {
    label: "Rain",
    unit: "in/h",
    maximum: 1,
    ticks: [0.1, 0.25, 0.5, 1],
    colors: ["#e3f8fa", "#8ddedf", "#32acc3", "#15788f", "#164568"],
  },
  snow: {
    label: "Snow",
    unit: "in/h",
    maximum: 3,
    ticks: [0.5, 1, 2, 3],
    colors: ["#f2ebff", "#caaff6", "#9e7ddd", "#714fbb", "#462781"],
  },
} satisfies Record<
  WeatherLayer,
  {
    label: string;
    unit: string;
    maximum: number;
    ticks: number[];
    colors: string[];
  }
>;

export const forecastLayers = ["wind", "rain", "snow"] as const;
export const pixelsPerCell = 12;
export const lastForecastHour = 48;

function rgb(hex: string) {
  const color = Number.parseInt(hex.slice(1), 16);
  return [color >> 16, (color >> 8) & 255, color & 255] as const;
}

const gradients = Object.fromEntries(
  forecastLayers.map((layer) => [layer, forecastStyles[layer].colors.map(rgb)]),
) as Record<WeatherLayer, ReturnType<typeof rgb>[]>;

export function boundedHour(hour: number) {
  return Number.isFinite(hour)
    ? Math.max(0, Math.min(lastForecastHour, Math.round(hour)))
    : 0;
}

export function forecastTime(anchor: string, hour: number) {
  return new Date(
    Date.parse(anchor) + boundedHour(hour) * 3600000,
  ).toISOString();
}

type Samples = [number, number, number, number];

function corners(
  cell: ForecastCorridor["grid"]["cells"][number],
  values: (number | null)[],
): Samples | undefined {
  const [, , nw, ne, sw, se] = cell;
  const samples = [values[nw], values[ne], values[sw], values[se]];
  if (
    samples.every(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value),
    )
  ) {
    return samples as Samples;
  }
}

export function coverageCells(
  grid: ForecastCorridor["grid"],
  values: (number | null)[],
) {
  return grid.cells.filter((cell) => corners(cell, values)).length;
}

export function interpolateIntensity(
  [nw, ne, sw, se]: Readonly<Samples>,
  east: number,
  south: number,
) {
  return (
    (nw * (1 - east) + ne * east) * (1 - south) +
    (sw * (1 - east) + se * east) * south
  );
}

function writeColor(
  pixels: Uint8ClampedArray,
  index: number,
  value: number,
  layer: WeatherLayer,
) {
  const scale = Math.max(0, Math.min(1, value / forecastStyles[layer].maximum));
  const colors = gradients[layer];
  const position = scale * (colors.length - 1);
  const lower = Math.floor(position);
  const a = colors[lower]!;
  const b = colors[Math.min(lower + 1, colors.length - 1)]!;
  for (const channel of [0, 1, 2] as const) {
    pixels[index + channel] =
      a[channel] + (b[channel] - a[channel]) * (position - lower);
  }
  // Calm areas stay faint so the basemap shows through; strong weather is
  // close to opaque. Colour still follows the linear legend scale.
  pixels[index + 3] = 24 + Math.sqrt(scale) * 186;
}

export function renderForecastPixels(
  grid: ForecastCorridor["grid"],
  values: (number | null)[],
  layer: WeatherLayer,
  buffer?: Uint8ClampedArray<ArrayBuffer>,
) {
  const width = grid.columns * pixelsPerCell;
  const height = grid.rows * pixelsPerCell;
  const pixels = buffer ?? new Uint8ClampedArray(width * height * 4);
  for (const cell of grid.cells) {
    const [column, row] = cell;
    const samples = corners(cell, values);
    for (let y = 0; y < pixelsPerCell; y++) {
      for (let x = 0; x < pixelsPerCell; x++) {
        const mapX = column * pixelsPerCell + x;
        const mapY = row * pixelsPerCell + y;
        const index = (mapY * width + mapX) * 4;
        if (samples) {
          const intensity = interpolateIntensity(
            samples,
            (x + 0.5) / pixelsPerCell,
            (y + 0.5) / pixelsPerCell,
          );
          writeColor(pixels, index, intensity, layer);
        } else {
          pixels.set([94, 106, 122, (mapX + mapY) % 6 < 2 ? 126 : 42], index);
        }
      }
    }
  }
  return { pixels, width, height };
}
