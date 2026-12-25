// task 调用命名参数对齐；声明组在 task 前正常收尾对齐。
module tb_axis_afifo;
    parameter int                 DATA_SIZE                = 5*DEPTH;
    reg           [  TDATA_W-1:0] data  [0:DATA_SIZE-1]             ;
    reg                           last  [0:DATA_SIZE-1]             ;
    reg           [TDATA_W/8-1:0] keep  [0:DATA_SIZE-1]             ;
    reg           [TDATA_W/8-1:0] strb  [0:DATA_SIZE-1]             ;
    reg           [    TID_W-1:0] id                                ;
    reg           [  TDEST_W-1:0] dest                              ;
    reg           [  TUSER_W-1:0] user  [0:DATA_SIZE-1]             ;
    reg                           wakeup [0:DATA_SIZE-1]            ;

    task automatic init();
    endtask

    initial begin
        fork begin
                m.mon_check(
                    .exp_tdata(data),
                    .exp_tlast(last),
                    .exp_tid  (id  ),
                    .exp_tdest(dest),
                    .exp_tuser(user)
                );
            end
            begin
                s.m_burst(
                    .tdata(data),
                    .tlast(last),
                    .tkeep(keep),
                    .tstrb(strb),
                    .tid  (id  ),
                    .tdest(dest),
                    .tuser(user)
                );
            end
        join
    end
endmodule
