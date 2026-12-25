# Vivado 2018.3 Hardware Manager operations. VIO and capture procedures are in hardware-vio.tcl and hardware-capture.tcl.
proc operate {target device} {
    global action part hasLtx cell vioCell pulse
    set actual [get_property PART $device]
    record device $target $device $actual [get_property IDCODE_HEX $device]
    if {$action eq "scan"} {return}
    if {![string equal -nocase $part $actual]} {error "Unexpected device part $actual"}
    current_hw_device $device
    if {$hasLtx} {set_property PROBES.FILE [file normalize probes.ltx] $device}
    if {$action eq "program"} {
        set_property PROGRAM.FILE [file normalize image.bit] $device
        record programming
        program_hw_devices $device
        record downloaded
        after 500
    }
    refresh_hw_device $device
    if {[get_property REGISTER.IR.BIT5_DONE $device] ne "1"} {error "Device DONE is low"}
    record done
    if {!$hasLtx} {return}
    set selected {}
    foreach core [get_hw_ilas -quiet -of_objects $device] {
        set name [get_property CELL_NAME $core]
        set depth [get_property CONTROL.DATA_DEPTH $core]
        record ila $name $depth
        foreach p [get_hw_probes -quiet -of_objects $core] {
            record probe [get_property NAME $p] [get_property WIDTH $p]
        }
        if {$name eq $cell} {lappend selected $core}
    }
    set vios [get_hw_vios -quiet -of_objects $device]
    set vio {}
    set output {}
    if {$vioCell ne ""} {
        set matches {}
        foreach v $vios {
            if {[get_property CELL_NAME $v] eq $vioCell} {lappend matches $v}
        }
        if {[llength $matches] != 1} {error "VIO not found or ambiguous: $vioCell"}
        set vio [lindex $matches 0]
        refresh_hw_vio -update_output_values $vio
        if {$pulse ne ""} {
            set output [vio_output $vio $pulse]
            if {[get_property WIDTH $output] != 1 || [vio_hex [get_property OUTPUT_VALUE $output]] ne "0"} {
                error "Pulse requires a single-bit output currently low: $pulse"
            }
        }
        if {$action eq "vio.write"} {vio_stage $vio}
        if {$action eq "vio.pulse"} {vio_pulse $vio $output}
    }
    if {$action eq "capture"} {
        if {[llength $selected] != 1} {error "ILA not found or ambiguous: $cell. Check debug hub clock, reset, BSCAN and LTX"}
        capture [lindex $selected 0] $vio $output
    }
    vio_report $vios
}

proc hardware {} {
    global action expected targetName deviceName opened connected
    set actual [version -short]
    if {$actual ne $expected} {error "Vivado version $actual does not match XPR $expected"}
    record version $actual
    open_hw
    connect_hw_server -url localhost:3121
    set connected 1
    set found 0
    foreach t [get_hw_targets -quiet] {
        if {$action ne "scan" && $t ne $targetName} {continue}
        open_hw_target $t
        set opened $t
        foreach d [get_hw_devices -quiet] {
            if {$action ne "scan" && $d ne $deviceName} {continue}
            operate $t $d
            incr found
        }
        close_hw_target $t
        set opened {}
    }
    if {$action ne "scan" && $found != 1} {error "Selected cable or device not found"}
    record complete
}

set opened {}
set connected 0
set report [open hardware.tsv w]
fconfigure $report -encoding utf-8 -translation lf
set failed [catch {hardware} failure]
if {$opened ne ""} {catch {close_hw_target $opened}}
if {$connected} {catch {disconnect_hw_server}}
catch {close_hw}
close $report
if {$failed} {
    puts "SVTOOLS_TCL_ERROR [string map [list \n { } \r { }] $failure]"
    exit 1
}
