// A tiny program with a bit of everything the real one uses: templates,
// numbers with a point, tables, a virtual call and an interrupt routine.
#include <stddef.h>
#include <stdint.h>

struct Color {
  uint16_t r, g, b;
  Color mix(Color to, uint32_t x) const {
    auto one = [x](uint32_t a, uint32_t z) { return uint16_t((a * (32768 - x) + z * x) >> 15); };
    return {one(r, to.r), one(g, to.g), one(b, to.b)};
  }
};

template <int R, int G, int B>
struct Rgb {
  Color at(int) { return {R * 257, G * 257, B * 257}; }
};

template <class A, class B, int millis>
struct Wave {
  A a;
  B b;
  float phase = 0;
  void run(float seconds) {
    phase += seconds * 1000.0f / millis;
    if (phase > 1.0f) phase -= 1.0f;
  }
  Color at(int led) {
    float x = phase + led * 0.013f;
    x -= int(x);
    return a.at(led).mix(b.at(led), uint32_t(4.0f * x * (1.0f - x) * 32767.0f));
  }
};

struct Style {
  virtual void draw(Color *leds, size_t n) = 0;
};

template <class T>
struct StyleOf : Style {
  T t;
  void draw(Color *leds, size_t n) override {
    t.run(0.004f);
    for (size_t i = 0; i < n; i++) leds[i] = t.at(int(i));
  }
};

StyleOf<Wave<Rgb<0, 0, 255>, Rgb<255, 255, 255>, 700>> blue;
StyleOf<Wave<Wave<Rgb<255, 0, 0>, Rgb<255, 120, 0>, 90>, Rgb<40, 0, 0>, 1300>> *unused;
Color leds[144];
volatile uint32_t ticks;

extern "C" {
extern uint32_t data_from[], data_to[], data_end[], bss_to[], bss_end[], stack_top[];
extern void (*init_from[])(), (*init_end[])();

void tick() { ticks = ticks + 1; }

void start() {
  for (uint32_t *from = data_from, *to = data_to; to < data_end;) *to++ = *from++;
  for (uint32_t *to = bss_to; to < bss_end;) *to++ = 0;
  for (auto f = init_from; f < init_end; f++) (*f)();
  Style *style = &blue;
  for (;;) {
    uint32_t now = ticks;
    style->draw(leds, 144);
    while (ticks == now) __asm__ volatile("wfi");
  }
}

__attribute__((section(".table"), used)) void *const table[16] = {
    stack_top, (void *)start, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr,
    nullptr,   nullptr,       nullptr, nullptr, nullptr, nullptr, nullptr, (void *)tick};
}
