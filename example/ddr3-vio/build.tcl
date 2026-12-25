# From a fresh build directory: vivado -mode batch -source build.tcl -tclargs <example-root>
if {[version -short] ne "2018.3" || $argc != 1} {error "Expected Vivado 2018.3 and example root"}
set src [file normalize [file join [lindex $argv 0] project ddr3_pl_test.srcs]]
set here [file dirname [file normalize [info script]]]
if {[file exists lab] || [file exists top.bit]} {error "Use an empty build directory"}
file mkdir lab
file copy $src/sources_1/ip/ddr3 lab/ddr3
proc read_text {name} {
    set f [open $name r]
    fconfigure $f -encoding iso8859-1
    set data [read $f]
    close $f
    return $data
}
proc save_text {name data} {
    set f [open $name {WRONLY CREAT EXCL}]
    fconfigure $f -encoding iso8859-1 -translation lf
    puts $f $data
    close $f
}
set top [read_text $src/sources_1/top.v]
if {[regsub {\.sys_rst\s*\(\s*sys_rst\s*\)} $top {.sys_rst(1'b1)} top] != 1 ||
    [regsub -all {\.rst\s*\(\s*rst\s*\)} $top {.rst(test_reset)} top] != 2 ||
    [regsub {ddr3\s+u_ddr3} $top {`include "control.vh"
ddr3 u_ddr3} top] != 1} {error "Unexpected DDR3 RTL revision"}
file copy $here/control.vh lab/control.vh
save_text lab/top.v $top
set xdc [read_text $src/constrs_1/new/ddr3_test.xdc]
if {[regsub {connect_debug_port dbg_hub/clk \[get_nets mem_clk\]} $xdc {connect_debug_port dbg_hub/clk [get_nets vio_clk]} xdc] != 1} {error "Debug hub clock not found"}
regsub {C_CLK_INPUT_FREQ_HZ 300000000} $xdc {C_CLK_INPUT_FREQ_HZ 65000000} xdc
# The supplied top XDC reverses P/N. Use the MIG constraints (H9=P, G9=N).
regsub -all -line {^(create_clock|set_property (PACKAGE_PIN|IOSTANDARD)) [^\n]*sys_clk_[pn][^\n]*$} $xdc {} xdc
save_text lab/top.xdc $xdc
create_project -in_memory -part xc7z100ffg900-2
set_property target_language Verilog [current_project]
create_ip -name vio -vendor xilinx.com -library ip -version 3.0 -module_name vio_control -dir [file normalize lab]
set_property -dict [list CONFIG.C_NUM_PROBE_IN 4 CONFIG.C_NUM_PROBE_OUT 2 CONFIG.C_PROBE_IN3_WIDTH 8 CONFIG.C_PROBE_OUT1_WIDTH 8 CONFIG.C_PROBE_OUT0_INIT_VAL 0x0 CONFIG.C_PROBE_OUT1_INIT_VAL 0x00] [get_ips vio_control]
generate_target all [get_ips vio_control]
synth_ip [get_ips vio_control]
read_ip lab/ddr3/ddr3.xci
read_verilog [list $src/sources_1/mem_burst.v $src/sources_1/mem_test.v lab/top.v]
read_xdc lab/top.xdc
synth_design -top top -part xc7z100ffg900-2 -include_dirs [file normalize lab]
create_clock -name vio_clock -period 10.0 [get_pins startup/CFGMCLK]
set sync_inputs [get_pins -hier -regexp {^(start|calib|running|error)_sync_reg\[0\]/D$}]
if {[llength $sync_inputs] != 4} {error "Missing synchronizer stage"}
set_false_path -to $sync_inputs
write_checkpoint lab/synth.dcp
opt_design
place_design
route_design
if {[get_property PACKAGE_PIN [get_ports sys_clk_p]] ne "H9" || [get_property PACKAGE_PIN [get_ports sys_clk_n]] ne "G9"} {error "Clock pin mismatch"}
report_io -file pins.rpt
report_route_status -file route.rpt
report_timing_summary -file timing.rpt -warn_on_violation
write_debug_probes top.ltx
write_bitstream top.bit

