# Vivado 2018.3 Hardware Manager. Arguments are data, never Tcl fragments.
proc record {args} {
    global report
    foreach field $args {
        if {[regexp {[\r\n\t]} $field]} {error "Invalid hardware field"}
    }
    puts $report [join $args "\t"]
    flush $report
}

proc capture {core} {
    global trigger compare position waitMs
    set depth [get_property CONTROL.DATA_DEPTH $core]
    if {$position >= $depth} {error "Trigger position outside ILA depth $depth"}
    set matched {}
    foreach probe [get_hw_probes -of_objects $core] {
        if {[get_property NAME $probe] eq $trigger} {lappend matched $probe}
    }
    if {$trigger ne "" && [llength $matched] != 1} {error "Trigger probe not found or ambiguous: $trigger"}
    if {$trigger ne "" && [get_property WIDTH $matched] != [string length $compare]} {
        error "Trigger width does not match probe"
    }
    reset_hw_ila -reset_compare_values true $core
    set_property CONTROL.TRIGGER_POSITION $position $core
    if {$trigger eq ""} {
        run_hw_ila -trigger_now $core
    } else {
        set_property TRIGGER_COMPARE_VALUE "eq[string length $compare]'b$compare" $matched
        run_hw_ila $core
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
    global action part hasLtx cell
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
    if {$action eq "capture"} {
        if {[llength $selected] != 1} {error "ILA not found or ambiguous: $cell. Check debug hub clock, reset, BSCAN and LTX"}
        capture [lindex $selected 0]
    }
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
