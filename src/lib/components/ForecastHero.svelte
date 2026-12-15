<script lang="ts">
  import { mapWeatherToEmoji } from "#lib/weather-emoji.js";

  export interface HeroData {
    temperature: number;
    temperatureUnit: string;
    heatIndex: number | null;
    windChill: number | null;
    shortForecast: string;
    windSpeed: string;
    humidity: number | null;
    pop: number | null;
    isDaytime: boolean;
    dailyName: string | null;
    dailyHighLow: string | null;
  }

  export interface SunEvent {
    kind: "rise" | "set";
    time: string;
  }

  let { hero, sunEvent }: { hero: HeroData; sunEvent: SunEvent | null } =
    $props();
</script>

<section class="card my-4" aria-label="Current conditions">
  <div class="flex flex-wrap items-center gap-4">
    <span class="text-4xl leading-none" aria-hidden="true">
      {mapWeatherToEmoji(hero.shortForecast)}
    </span>
    <span class="text-5xl leading-none font-bold">
      {hero.temperature}°{hero.temperatureUnit === "°F" ||
      hero.temperatureUnit === "F"
        ? ""
        : ` ${hero.temperatureUnit}`}
    </span>
    <div>
      <p class="mt-1 font-semibold">{hero.shortForecast}</p>
      {#if hero.heatIndex !== null}
        <p class="text-[0.95rem] text-zinc-500 dark:text-zinc-400">
          Heat index {hero.heatIndex}°
        </p>
      {:else if hero.windChill !== null}
        <p class="text-[0.95rem] text-zinc-500 dark:text-zinc-400">
          Wind chill {hero.windChill}°
        </p>
      {/if}
    </div>
  </div>
  <ul class="m-0 mt-3 flex list-none flex-wrap gap-1.5 p-0">
    {#if hero.dailyHighLow}
      <li class="chip">
        {hero.dailyName ?? "Today"}: {hero.dailyHighLow}
      </li>
    {/if}
    <li class="chip">Wind {hero.windSpeed}</li>
    {#if hero.humidity !== null}
      <li class="chip">Humidity {hero.humidity}%</li>
    {/if}
    {#if hero.pop !== null}
      <li class="chip">Precip {hero.pop}%</li>
    {/if}
    {#if sunEvent}
      <li class="chip">
        {sunEvent.kind === "rise" ? "🌅 Sunrise" : "🌇 Sunset"}
        {sunEvent.time}
      </li>
    {/if}
  </ul>
</section>
