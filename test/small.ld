MEMORY {
  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 16K
  RAM (rwx) : ORIGIN = 0x20000000, LENGTH = 16K
}
ENTRY(start)
SECTIONS {
  .text : { KEEP(*(.table)) *(.text*) *(.rodata*) . = ALIGN(4);
            init_from = .; KEEP(*(.init_array*)) init_end = .; } > FLASH
  .ARM.exidx : { *(.ARM.exidx*) } > FLASH
  .data : { data_to = .; *(.data*) . = ALIGN(4); data_end = .; } > RAM AT> FLASH
  data_from = LOADADDR(.data);
  .bss (NOLOAD) : { bss_to = .; *(.bss*) . = ALIGN(4); bss_end = .; } > RAM
  stack_top = ORIGIN(RAM) + LENGTH(RAM);
}
