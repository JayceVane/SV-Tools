# Vivado 2018.3 Hardware Manager. Arguments are data, never Tcl fragments.
proc record {args} {
    global report
    foreach field $args {
        if {[regexp {[\r\n\t]} $field]} {error "Invalid hardware field"}
    }
    puts $report [join $args "\t"]
    flush $report
}

# Read back the physical VIO outputs before staging any changes. No pattern matching
# on user-supplied object names and no writes until the entire batch is validated.
proc vio_hex {value} {
    set value [string tolower $value]
    regsub {^0x} $value {} value
    if {![regexp {^[0-9a-f]+$} $value]} {error "Unknown VIO value: $value"}
    set value [string trimleft $value 0]
    if {$value eq ""} {return 0}
    return $value
}

proc vio_direction {p} {
    if {[lsearch -exact [list_property $p] OUTPUT_VALUE] >= 0} {return OUT}
    return IN
}

proc vio_output {core name} {
    set found {}
    foreach p [get_hw_probes -quiet -of_objects $core] {
        if {[get_property NAME $p] eq $name} {lappend found $p}
    }
    if {[llength $found] != 1} {error "VIO output not found or ambiguous: $name"}
    set p [lindex $found 0]
    if {[vio_direction $p] ne "OUT"} {error "Read-only VIO input: $name"}
    return $p
}

proc vio_stage {core} {
    global writeCount
    set batch {}
    for {set i 0} {$i < $writeCount} {incr i} {
        set name [set ::output$i]
        set n [set ::value$i]
        set p [vio_output $core $name]
        set w [get_property WIDTH $p]
        if {$n < -(1 << ($w-1)) || $n >= (1 << $w)} {error "VIO value outside $w-bit range: $name"}
        set bits [format %llx [expr {$n & ((1 << $w) - 1)}]]
        lappend batch [list $p $name [vio_hex [get_property OUTPUT_VALUE $p]] $bits]
    }
    set outputs {}
    foreach entry $batch {
        lassign $entry p name before bits
        set_property OUTPUT_VALUE $bits $p
        lappend outputs $p
    }
    commit_hw_vio $outputs
    refresh_hw_vio -update_output_values $core
    foreach entry $batch {
        lassign $entry p name before bits
        set actual [vio_hex [get_property OUTPUT_VALUE $p]]
        record change $name $before $bits $actual
        if {$actual ne $bits} {error "VIO readback mismatch: $name"}
    }
}

proc vio_drive {core p value} {
    set_property OUTPUT_VALUE $value $p
    commit_hw_vio $p
    refresh_hw_vio -update_output_values $core
    if {[vio_hex [get_property OUTPUT_VALUE $p]] ne $value} {error "VIO pulse readback mismatch"}
}

proc vio_pulse {core p} {
    global pulse duration
    set failed [catch {
        vio_drive $core $p 1
        record pulseHigh $pulse
        after $duration
    } why]
    if {[catch {vio_drive $core $p 0} restoreError]} {
        error "Cannot confirm VIO output returned low: $pulse ($restoreError)"
    }
    record restored $pulse
    if {$failed} {error $why}
}

proc vio_report {cores} {
    foreach core $cores {
        refresh_hw_vio -update_output_values $core
        record vio [get_property CELL_NAME $core]
        foreach p [get_hw_probes -quiet -of_objects $core] {
            set dir [vio_direction $p]
            set field [expr {$dir eq "IN" ? "INPUT_VALUE" : "OUTPUT_VALUE"}]
            record vioProbe [get_property NAME $p] $dir [get_property WIDTH $p] [vio_hex [get_property $field $p]]
        }
    }
}

proc capture {core vio output} {
    global triggerCount triggerMode position waitMs
    set depth [get_property CONTROL.DATA_DEPTH $core]
    if {$position >= $depth} {error "Trigger position outside ILA depth $depth"}
    set conditions {}
    for {set i 0} {$i < $triggerCount} {incr i} {
        set name [set ::triggerProbe$i]
        set compare [set ::triggerCompare$i]
        set matched {}
        foreach probe [get_hw_probes -of_objects $core] {
            if {[get_property NAME $probe] eq $name} {lappend matched $probe}
        }
        if {[llength $matched] != 1} {error "Trigger probe not found or ambiguous: $name"}
        if {[get_property WIDTH $matched] != [string length $compare]} {
            error "Trigger width does not match probe: $name"
        }
        lappend conditions [list $matched $compare]
    }
    if {$triggerCount > 0 && [lsearch -exact {AND OR NAND NOR} $triggerMode] < 0} {
        error "Unsupported trigger mode: $triggerMode"
    }
    reset_hw_ila -reset_compare_values true $core
    set_property CONTROL.TRIGGER_POSITION $position $core
    if {$triggerCount == 0} {
        run_hw_ila -trigger_now $core
    } else {
        set_property CONTROL.TRIGGER_CONDITION $triggerMode $core
        foreach entry $conditions {
            lassign $entry probe compare
            set_property TRIGGER_COMPARE_VALUE "eq[string length $compare]'b$compare" $probe
        }
        run_hw_ila $core
    }
    record armed
    if {$output ne "" && [catch {vio_pulse $vio $output} cause]} {
        catch {stop_hw_ila $core}
        error $cause
    }
    if {[catch {wait_on_hw_ila -timeout [expr {$waitMs / 60000.0}] $core} why]} {
        catch {stop_hw_ila $core}
        error "ILA wait failed: $why"
    }
    set data [upload_hw_ila_data $core]
    write_hw_ila_data -csv_file capture.csv $data
    write_hw_ila_data -vcd_file capture.vcd $data
    record captured $depth
}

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
